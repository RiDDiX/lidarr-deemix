import Fastify from 'fastify';
import {
  search,
  getArtist,
  getAlbum,
  deemixArtist,
  decodeFakeId,
  isFakeId,
} from './deemix.js';
import { deezerEnabled, forwardBody, overrideMb } from './helpers.js';
import { fetchFromLidarr } from './lidarr.js';
import { proxyToScrobbler } from './scrobbler.js';

const LIDARR_API_URL = 'https://api.lidarr.audio';
const FETCH_TIMEOUT = 30000;

export const fastify = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || 'info',
    // query strings carry Last.fm api_key/sk/api_sig - never log them
    serializers: {
      req: (r) => ({ method: r.method, url: r.url.split('?')[0] }),
    },
    transport: {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'HH:MM:ss Z',
        ignore: 'pid,hostname'
      }
    }
  }
});

// Keep non-JSON bodies (e.g. application/x-www-form-urlencoded from
// audioscrobbler clients) as raw buffers so they can be proxied untouched.
// Without this parser Fastify rejects such requests with 415.
fastify.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => {
  done(null, body);
});

const VERSION_RE = /^v\d+(\.\d+)?$/;

// pass Lidarr client errors through; anything else is an upstream failure, not ours
function upstreamStatus(error: any): number {
  const status = error?.statusCode;
  return status >= 400 && status < 500 ? status : 502;
}

// Health check endpoint
fastify.get('/health', async () => {
  return { status: 'ok', timestamp: new Date().toISOString() };
});

// Search endpoint - /api/v0.4/search
// Lidarr uses three shapes here:
//   type=all    -> manual "Add New" search, expects [{score?, artist, album}] wrappers
//   type=artist -> automatic artist lookup (import lists), expects bare ArtistResource[]
//   type=album  -> automatic album lookup, expects bare AlbumResource[] with artists+releases
fastify.get('/api/:version/search', async (request, reply) => {
  const { version } = request.params as { version: string };
  if (!VERSION_RE.test(version)) {
    reply.code(404);
    return { error: 'Not found' };
  }
  const { type, query, term } = request.query as { type?: string; query?: string; term?: string };
  const searchTerm = query || term || '';
  const searchType = type || 'all';

  fastify.log.info(`Search request: term="${searchTerm}" type="${searchType}"`);

  // Fetch from Lidarr API, forwarding the original query string untouched so
  // parameters like artist=... and includeTracks=1 are preserved
  let lidarrData: any[] = [];
  try {
    const queryIndex = request.url.indexOf('?');
    const queryString = queryIndex >= 0 ? request.url.slice(queryIndex) : '';
    const data = await fetchFromLidarr(`/api/${encodeURIComponent(version)}/search${queryString}`);
    if (Array.isArray(data)) {
      lidarrData = data;
    }
  } catch (error) {
    fastify.log.warn({ err: error }, 'Failed to fetch from Lidarr API, using Deezer only');
  }

  // Album searches must stay bare AlbumResource[]; injecting artist objects
  // makes Lidarr's MapSearchResult throw and aborts the whole search
  if (searchType === 'album') {
    return lidarrData;
  }

  if (!deezerEnabled()) {
    return lidarrData;
  }

  // Enhance with Deezer results
  let enhancedResults: any[];
  try {
    enhancedResults = await search(lidarrData, searchTerm, searchType === 'all');
  } catch (searchError) {
    if (overrideMb()) {
      fastify.log.error({ err: searchError }, 'Deezer search failed');
      reply.code(502);
      return { error: 'Upstream request failed' };
    }
    fastify.log.warn({ err: searchError }, 'Deezer enhancement failed, returning Lidarr data only');
    enhancedResults = lidarrData;
  }

  fastify.log.info(`Search results: ${lidarrData.length} from Lidarr, ${enhancedResults.length} total after enhancement`);

  return enhancedResults;
});

// Artist endpoint - /api/v0.4/artist/{id}
fastify.get('/api/:version/artist/:artistId', async (request, reply) => {
  const { version, artistId } = request.params as { version: string; artistId: string };
  if (!VERSION_RE.test(version)) {
    reply.code(404);
    return { error: 'Not found' };
  }
  
  fastify.log.info(`Artist request: ${artistId}`);
  
  // Check if this is a Deemix fake ID
  if (isFakeId(artistId, 'artist')) {
    const realId = decodeFakeId(artistId, 'artist');
    try {
      const artistData = realId && await deemixArtist(realId);
      if (artistData) {
        return artistData;
      }
    } catch (error) {
      // not a 404: Lidarr deletes artists that are "not found"
      fastify.log.error({ err: error }, 'Deezer artist fetch failed');
      reply.code(upstreamStatus(error));
      return { error: 'Upstream request failed' };
    }

    reply.code(404);
    return { error: 'Artist not found' };
  }

  // In override mode real MusicBrainz artists are deliberately 404'd so Lidarr
  // only ever uses Deemix IDs (prevents mixed-ID duplicates; upstream behavior)
  if (overrideMb()) {
    reply.code(404);
    return { error: 'Artist not found' };
  }

  // Fetch from Lidarr and enhance with Deemix
  try {
    let artistData = await fetchFromLidarr(`/api/${encodeURIComponent(version)}/artist/${encodeURIComponent(artistId)}`);
    
    if (!artistData) {
      reply.code(404);
      return { error: 'Artist not found' };
    }
    
    // Enhance with Deezer data
    if (deezerEnabled() && artistData.artistname) {
      artistData = await getArtist(artistData);
      fastify.log.info(`Enhanced artist: ${artistData.artistname}`);
    }
    
    return artistData;
  } catch (error) {
    fastify.log.error({ err: error }, 'Artist fetch failed');
    reply.code(upstreamStatus(error));
    return { error: 'Upstream request failed' };
  }
});

// Album endpoint - /api/v0.4/album/{id}
fastify.get('/api/:version/album/:albumId', async (request, reply) => {
  const { version, albumId } = request.params as { version: string; albumId: string };
  if (!VERSION_RE.test(version)) {
    reply.code(404);
    return { error: 'Not found' };
  }
  
  fastify.log.info(`Album request: ${albumId}`);
  
  // Check if this is a Deemix fake ID
  if (isFakeId(albumId, 'album')) {
    const realId = decodeFakeId(albumId, 'album');
    try {
      const albumData = realId && await getAlbum(realId);
      if (albumData) {
        return albumData;
      }
    } catch (error) {
      // not a 404: Lidarr deletes albums that are "not found"
      fastify.log.error({ err: error }, 'Deezer album fetch failed');
      reply.code(upstreamStatus(error));
      return { error: 'Upstream request failed' };
    }

    reply.code(404);
    return { error: 'Album not found' };
  }
  
  // Fetch from Lidarr
  try {
    const albumData = await fetchFromLidarr(`/api/${encodeURIComponent(version)}/album/${encodeURIComponent(albumId)}`);
    
    if (!albumData) {
      reply.code(404);
      return { error: 'Album not found' };
    }
    
    return albumData;
  } catch (error) {
    fastify.log.error({ err: error }, 'Album fetch failed');
    reply.code(upstreamStatus(error));
    return { error: 'Upstream request failed' };
  }
});

// Audioscrobbler proxy - handles ws.audioscrobbler.com requests redirected by mitmproxy
for (const path of ['/2.0', '/2.0/*']) {
  fastify.all(path, proxyToScrobbler);
}

// Catch-all proxy for other api.lidarr.audio endpoints
fastify.all('/api/*', async (request, reply) => {
  const path = request.url;
  fastify.log.info(`Proxying: ${request.method} ${path.split('?')[0]}`);
  
  try {
    // Build headers - forward relevant original headers
    const headers: Record<string, string> = {
      'User-Agent': 'LidarrDeemixProxy/2.0',
      'Accept': 'application/json',
    };
    
    // Forward content-type for requests with body
    const incomingCT = request.headers['content-type'];
    if (incomingCT && typeof incomingCT === 'string') {
      headers['Content-Type'] = incomingCT;
    }
    
    const fetchOpts: RequestInit = {
      method: request.method,
      headers,
      body: forwardBody(request),
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    };

    const response = await fetch(`${LIDARR_API_URL}${path}`, fetchOpts);
    
    reply.code(response.status);
    
    for (const name of ['content-type', 'cache-control', 'etag']) {
      const value = response.headers.get(name);
      if (value) {
        reply.header(name, value);
      }
    }
    
    return reply.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    fastify.log.error({ err: error }, 'Proxy request failed');
    reply.code(502);
    return { error: 'Bad Gateway' };
  }
});

// Error handler - preserve the original status code (415, 400, ...) so
// client errors are not masked as generic 500s
fastify.setErrorHandler(async (error: any, _request, reply) => {
  fastify.log.error({ err: error }, 'Server error');
  const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
  reply.code(statusCode).send(
    statusCode < 500
      ? { error: 'Request failed', message: error.message }
      : { error: 'Request failed' }
  );
});
