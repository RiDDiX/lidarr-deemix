<div align="center">
<img src="./images/logo.webp" height="200" /><br />
<h1>Lidarr-Deemix</h1>
<h4><i>"Enrich Lidarr with Deezer metadata"</i></h4>

[![Docker Build](https://github.com/RiDDiX/lidarr-deemix/actions/workflows/container.yml/badge.svg)](https://github.com/RiDDiX/lidarr-deemix/actions/workflows/container.yml)
[![Version](https://img.shields.io/github/v/release/RiDDiX/lidarr-deemix?style=flat)](https://github.com/RiDDiX/lidarr-deemix/releases)
[![Container Image](https://img.shields.io/badge/ghcr.io-riddix%2Flidarr--deemix-blue?logo=docker&style=flat)](https://github.com/RiDDiX/lidarr-deemix/pkgs/container/lidarr-deemix)

[![Sponsor](https://img.shields.io/badge/Sponsor-%E2%9D%A4-ea4aaa?logo=githubsponsors&style=flat)](https://github.com/sponsors/RiDDiX)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support-ff5e5b?logo=ko-fi&logoColor=white&style=flat)](https://ko-fi.com/riddix)
[![PayPal](https://img.shields.io/badge/PayPal-Donate-003087?logo=paypal&style=flat)](https://www.paypal.me/RiDDiX93)

</div>

---

## 🎯 What it does

Lidarr uses MusicBrainz (via `api.lidarr.audio`) for artist/album metadata. However, MusicBrainz is often incomplete, especially for regional or niche artists.

**Lidarr-Deemix** acts as a transparent proxy that:
- Intercepts Lidarr's API requests to `api.lidarr.audio`
- Enriches the results with additional artists/albums from **Deezer**
- Returns combined results to Lidarr - no modifications to Lidarr needed!

## ✨ Features

- 🔍 **Enhanced Search** - Find artists/albums that MusicBrainz doesn't have
- 🎨 **Album Art** - Automatic cover images from Deezer
- 🔄 **Seamless Integration** - Works as a drop-in proxy, no Lidarr modifications
- 🐳 **Docker Ready** - Multi-arch images (amd64/arm64)
- ⚡ **Lightweight** - Alpine-based, minimal footprint

---

## 🚀 Quick Start

### Docker Compose (Recommended)

```yaml
services:
  lidarr-deemix:
    image: ghcr.io/riddix/lidarr-deemix:latest
    container_name: lidarr-deemix
    restart: unless-stopped
    ports:
      - "8080:8080"          # see the security note below
```

> ⚠️ **Security note:** Port 8080 is an **anonymous HTTP forward proxy** (mitmproxy).
> `--allow-hosts` only limits what gets MITM-intercepted — CONNECT tunnels to arbitrary
> hosts are passed through. Never expose this port to the internet. If Lidarr runs on
> the same host, bind to localhost (`"127.0.0.1:8080:8080"`) or use an internal Docker
> network without publishing the port. Proxy authentication can be enabled via
> `MITM_EXTRA_ARGS=--proxyauth user:pass`.

No Deezer account or ARL token needed - only the public Deezer API is used.

---

## ⚙️ Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DEEZER_ENABLED` | `true` | `false` passes MusicBrainz data through unchanged (also turns off `OVERRIDE_MB`) |
| `MITM_PORT` | `8080` | External proxy port. **Note:** if you change this, you must also adjust the container port mapping (e.g. `"9090:9090"`) |
| `PROXY_PORT` | `7171` | Internal Node.js API port (mitmproxy forwards to it) |
| `HOST` | `127.0.0.1` | Listen address of the Node.js API server; must be loopback or `0.0.0.0` (startup probe and HEALTHCHECK use 127.0.0.1) |
| `PROXY_HOST` | `127.0.0.1` | Address mitmproxy forwards intercepted requests to |
| `PRIO_DEEMIX` | `false` | Prioritize Deezer albums over MusicBrainz |
| `OVERRIDE_MB` | `false` | Use Deezer data only (ignores MusicBrainz; real MB artist IDs deliberately return 404) |
| `PREFER_SPECIAL_EDITIONS` | `false` | Prefer Deluxe/Extended editions over standard albums |
| `DEEMIX_MAX_ALBUMS` | `500` | Cap for Deezer album search results per artist refresh |
| `LIDARR_URL` | - | Your Lidarr instance URL. Recommended: lets a Deezer album keep its artist when you refresh only that album right after a container restart |
| `LIDARR_API_KEY` | - | Your Lidarr API key (used together with `LIDARR_URL`) |
| `LOG_LEVEL` | `info` | Logging level (debug, info, warn, error) |
| `MITM_EXTRA_ARGS` | - | Extra arguments for mitmdump, e.g. `--proxyauth user:pass` |

### Lidarr Setup

1. Go to **Settings → General**
2. Configure proxy settings:
   - **Use Proxy:** ✅ Enabled
   - **Proxy Type:** HTTP(S)
   - **Hostname:** IP/hostname of lidarr-deemix container
   - **Port:** `8080`
   - **Bypass Proxy for Local Addresses:** ✅ Enabled
3. Set **Certificate Validation:** to `Disabled`
4. Click **Save**

![Lidarr Settings](./images/lidarr-deemix-conf.png)

### Spotify Integration

Lidarr's built-in **Spotify integration** (playlist imports, etc.) works automatically — no configuration needed. The proxy detects Spotify API requests (`/api/v0.4/spotify/*`) and passes them directly to `api.lidarr.audio` without interception.

---

## 🔧 Advanced Usage

### Without Deezer (MusicBrainz Proxy Only)

```yaml
environment:
  - DEEZER_ENABLED=false
```

> ⚠️ Lidarr then drops Deezer albums without files from MusicBrainz artists on the next refresh.

### Override MusicBrainz Completely

Use only Deezer data (useful if MusicBrainz data is wrong):

```yaml
environment:
  - OVERRIDE_MB=true
  - LIDARR_URL=http://lidarr:8686
  - LIDARR_API_KEY=your_api_key
```

> ⚠️ **Warning:** This will remove all MusicBrainz-imported artists/albums!

---

## 📊 Architecture

```
                         Lidarr-Deemix Container
                    ┌─────────────────────────────────┐     ┌─────────────────┐
┌─────────────┐     │  ┌───────────┐   ┌───────────┐  │  ┌─▶│ api.lidarr.audio│
│             │     │  │ mitmproxy │──▶│  Node.js  │──┼──┤  │  (MusicBrainz)  │
│   Lidarr    │────▶│  │  (:8080)  │   │  (:7171)  │  │  │  └─────────────────┘
│             │     │  └─────┬─────┘   └───────────┘  │  │  ┌─────────────────┐
└─────────────┘     │        │                        │  └─▶│ api.deezer.com  │
                    │   passthrough                   │     └─────────────────┘
                    │   (indexers, downloads, Spotify)│
                    └─────────────────────────────────┘
```

- **mitmproxy** — Only intercepts `api.lidarr.audio` and `ws.audioscrobbler.com`. All other traffic (indexers, download clients, notifications, Spotify) passes through as a clean TCP tunnel.
- **Node.js** - Enhances metadata API responses with data from the public Deezer API, proxies audioscrobbler.

---

## 🐛 Troubleshooting

### Check container logs
```bash
docker logs lidarr-deemix
```

### Health check
```bash
# Docker built-in health status
docker inspect --format='{{.State.Health.Status}}' lidarr-deemix

# Or from inside the container
docker exec lidarr-deemix curl -sf http://localhost:7171/health
```

### Common issues

| Issue | Solution |
|-------|----------|
| Connection refused | Check if port 8080 is exposed and accessible |
| No Deezer results | Check that `DEEZER_ENABLED` is not `false` and the container can reach `api.deezer.com` |
| "Upstream request failed" (502) | Deezer or `api.lidarr.audio` did not answer. Lidarr keeps its data and retries on the next refresh |

---

## 📝 Changelog

See [CHANGELOG.md](./CHANGELOG.md) for version history.

---

## 🙏 Credits

- Original project by [ad-on-is](https://github.com/ad-on-is/lidarr-deemix)
- [Lidarr](https://lidarr.audio/) for being awesome

---

## ☕ Support

> **This project is and will remain free and open source.**
> I maintain it in my spare time because I believe in open source.

If you find this project useful, consider supporting its development:

[![PayPal](https://img.shields.io/badge/PayPal-Donate-blue?logo=paypal&style=for-the-badge)](https://www.paypal.me/RiDDiX93)

Your support helps cover hosting costs and motivates continued development. Thank you! ❤️

---

## 📄 License

MIT License - see [LICENSE](./LICENSE) for details
