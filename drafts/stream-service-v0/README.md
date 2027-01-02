# stream-service v0: one-tap ingest kit and link forge

A public, key-free description format for streaming ingest services (SRT,
SRTLA, RIST, RTMP(S), WHIP), and the tools that turn one description plus a
key kept on the user's device into ready-to-use app links.

```
service JSON (public, no keys)  ─┐
                                 ├─ forgeLinks() ─→ Moblin link · Larix Grove link · SRT/SRTLA URL
user config (key, region…)  ─────┘                  NOALBS stanza · IRLWhatever-style link · generic JSON
```

- **Schema:** [`schema/stream-service-v0.schema.json`](schema/stream-service-v0.schema.json),
  JSON Schema 2020-12. Key positions can only be the `{key}` RFC 6570 template
  variable; literal keys, credential query parameters, user-info and
  secret-named extensions are schema errors. A second rules layer checks
  templates, ranges, ids and secret-looking literals.
- **Catalog:** six synthetic services in [`catalog/`](catalog): self-hosted
  SLS + SRTLA relay, MediaMTX box, dual-region SRT cloud, RIST + RTMP(S)
  fallback, WHIP low-latency edge, community test relay. All hosts are under
  `example.org` or `example.invalid`.
- **Fixtures:** 16 valid and 42 invalid documents in [`fixtures/`](fixtures),
  each invalid one failing for one stated reason, cross-checked with
  python-jsonschema.
- **Forge, parsers, round trip:** [`src/forge.ts`](src/forge.ts),
  [`src/parsers.ts`](src/parsers.ts) (shares no code with the forge),
  [`src/roundtrip.ts`](src/roundtrip.ts).
- **Discovery:** [`src/discovery.ts`](src/discovery.ts) reads
  `https://<provider>/.well-known/stream-service`; the static fixture is in
  [`well-known/`](well-known).
- **Workbench:** [`dist/link-forge.html`](dist/link-forge.html), one offline
  file: pick or paste a service, enter a key that never leaves the tab, copy
  links or scan QR codes, inspect round trips.

Output formats, confidence levels and limits: [docs/formats.md](docs/formats.md).
Moblin field map against the Swift sources: [docs/moblin-compat.md](docs/moblin-compat.md).

## Use it

Node 23.6 or newer runs the TypeScript directly; there are no runtime
dependencies.

```sh
node src/cli.ts catalog                                   # validate the catalog
node src/cli.ts validate my-service.json                  # producer mode
node src/cli.ts validate their-service.json --reader      # unknown fields are warnings

# Keys come from the environment or stdin, never from argv.
read -rs STREAM_SERVICE_KEY && export STREAM_SERVICE_KEY
read -rs STREAM_SERVICE_PASSPHRASE && export STREAM_SERVICE_PASSPHRASE
node src/cli.ts forge catalog/example-srt-cloud.json --region eu-west --roundtrip
node src/cli.ts forge catalog/selfhost-mediamtx.json --host 192.0.2.10 --format moblin

node src/cli.ts parse 'srt://host.example.org:4001?streamid=live_x'   # any output format
node src/cli.ts diag catalog/example-srt-cloud.json         # redaction-safe export
node src/cli.ts qr - < link.txt > link.svg                   # QR code as SVG
node src/cli.ts discover https://srtcloud.example.org        # .well-known reader
```

Open `dist/link-forge.html` in a browser for the workbench. It works from
`file://`; its Content-Security-Policy allows only its own inline script and
style (by hash) and sets `connect-src 'none'`.

## Develop

```sh
npm install                     # typescript and @types/node, for tsc only
npm test                        # node --test
npm run typecheck
node scripts/verify.ts          # everything below in one table
bun scripts/build-workbench.ts  # rebuild dist/link-forge.html
```

Generated files and their generators: the schema (`scripts/gen-schema.ts`),
the fixtures (`scripts/gen-fixtures.ts`), `docs/moblin-compat.md`
(`scripts/gen-docs.ts`) and the workbench (`scripts/build-workbench.ts`). Each
has a `--check` mode used by `scripts/verify.ts`.

## Layout

```
schema/       the JSON Schema (generated, committed)
catalog/      six synthetic service descriptions + index.json
fixtures/     valid/ and invalid/ documents, manifest.json
well-known/   static .well-known/stream-service fixture and headers
src/          validator, RFC 6570, secrets, forge, parsers, round trip,
              redaction, discovery, QR encoder, CLI; src/web/ the workbench
tests/        node:test suites (unit, property-based, local HTTP server, CLI)
tools/        python-jsonschema cross-check
scripts/      generators, workbench build, verify
dist/         link-forge.html
```

## License

MIT.
