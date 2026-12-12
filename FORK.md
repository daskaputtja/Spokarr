# This fork

This is a fork of [BlugDeg/Spokarr](https://github.com/BlugDeg/Spokarr) with its own changes on `main`
(see `[Unreleased]` in the changelog). It publishes its own releases and Docker image, so a server
running this fork runs this fork's code, not upstream's.

## Image

| Tag | Meaning |
|---|---|
| `ghcr.io/daskaputtja/spokarr:latest` | latest release of this fork |
| `ghcr.io/daskaputtja/spokarr:0.16.0-kap.1` | one exact release (use this to pin or roll back) |
| `ghcr.io/daskaputtja/spokarr:edge` | current `main` of this fork, untested between releases |

Images are built for amd64 and arm64 by `.github/workflows/docker.yml`, with the repository's own
`GITHUB_TOKEN` only.

## Versions

A release is the upstream version it is based on plus `-kap.N`: `v0.16.0-kap.1`, `v0.16.0-kap.2`, …
After upstream's 0.17.0 has been synced in, numbering starts again at `v0.17.0-kap.1`. The base must
match `version` in `package.json`; in a fork, the workflow refuses any other tag, so a fork release can
never carry the same number as an upstream one. The image reports the full version, in the app
and at `/api/health`.

## Making a release

1. Make sure `main` holds what should be released and the last *Docker image* run on `main` is green.
2. **Releases → Draft a new release → Choose a tag**, type the new tag (e.g. `v0.16.0-kap.1`), target
   `main`, and **Create new tag on publish**. Click *Generate release notes*, then *Publish release*.
   (Or from a terminal: `git tag v0.16.0-kap.1 && git push origin v0.16.0-kap.1`.)
3. The *Docker image* workflow builds and pushes the image, then fills in the release's notes. If it
   refuses the tag, delete that tag and release and use the number the error names.

The release created in step 2 is kept as it is; the workflow only adds the image line to it.

## Keeping up with upstream

Once a week `.github/workflows/upstream-check.yml` compares this fork with upstream and keeps one
issue, *Upstream has new changes*, open while upstream has commits this fork lacks (it needs Issues
switched on in the fork's settings). To bring them in: **Sync fork → Update branch** on the fork's main
page. If GitHub reports a conflict, nothing is lost; resolve it in a pull request. Then make a release.

## Docker Compose

```yaml
services:
  spokarr:
    image: ghcr.io/daskaputtja/spokarr:latest
    container_name: spokarr
    restart: unless-stopped
    ports:
      - "5057:5057"
    volumes:
      - ./data:/data                 # settings, users, requests
      - /path/to/media:/media        # the disk with your downloads and your audiobooks
    environment:
      LIBRARY_DIR: /media/audiobooks # where Spokarr puts finished audiobooks
      PUID: 1000                     # the user that owns your media files
      PGID: 1000
```
