# Static `.well-known` fixture

`.well-known/stream-service.json` is what the synthetic provider
`srtcloud.example.org` (catalog entry `example-srt-cloud`) would publish at
`https://srtcloud.example.org/.well-known/stream-service` (RFC 8615). It is
rendered by `renderWellKnown()` and must stay byte-identical to that output
(`tests/discovery.test.ts` checks it).

A reader (`src/discovery.ts`) accepts it only when:

- it comes from `https://` (plain `http://` only for loopback test servers,
  with an explicit override), with no redirect;
- `Content-Type` is `application/json` or `application/stream-service+json`,
  UTF-8, and the body is at most 64 KiB;
- it validates against the schema and rules in reader mode, has no secret in
  the parsed document or the raw text, and says `published_by: provider`.

It then warns about literal hosts off the origin's registrable domain, a
missing `Cache-Control`, `ETag`/`Last-Modified` or CORS header, and caches the
file for `max-age` clamped to between one and seven days: refresh at most
daily, never per stream. [`_headers`](_headers) shows the recommended headers.
