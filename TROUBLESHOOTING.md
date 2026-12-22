# Troubleshooting

If you're a developer or tinkerer, this one is for you.

## First steps

```bash
# Container logs (both services log to stdout)
docker logs lidarr-deemix

# Health check
docker exec lidarr-deemix curl -sf http://127.0.0.1:7171/health
```

## Local testing

The easiest way to test locally is to:

- Clone Lidarr
- Build Lidarr
- Clone this repo
- Install mitmproxy
- Run Lidarr and this repo locally

### 1 Clone and Build Lidarr

You need `dotnet` installed for this. See [Lidarr contribution guide](https://wiki.servarr.com/lidarr/contributing) for further information.

```bash
git clone https://github.com/Lidarr/Lidarr.git
cd Lidarr
dotnet msbuild -restore src/Lidarr.sln -p:Configuration=Debug -p:Platform=Posix -t:PublishAllRids
# grab a coffee
```

### 2 Clone this repo and install deps

You'll need **nodejs (with npm)** for this one. Also, download and install [mitmproxy](https://mitmproxy.org/) on your system.

```bash
git clone https://github.com/RiDDiX/lidarr-deemix.git
cd lidarr-deemix
npm ci
```

### 3 Run

```bash
# terminal 1 (lidarr-deemix):
npm run dev
# terminal 2 (lidarr-deemix):
mitmweb -s ./python/http-redirect-request.py # opens a browser where you can inspect the requests from Lidarr

# terminal 3 (Lidarr)
./_output/net6.0/linux-x64/Lidarr # this will open a new browser
```

## Getting help

Open an issue or discussion: https://github.com/RiDDiX/lidarr-deemix/discussions
