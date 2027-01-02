# Output formats, confidence and known limits

`forgeLinks(serviceDoc, userConfig)` turns one public service description and
one private user config (key, passphrase, region or host, ingest) into six
outputs. Each output carries a **confidence** saying how its shape was checked:

| Confidence | Meaning |
| --- | --- |
| `source-checked` | Checked line by line against the app's source code (Moblin). |
| `spec` | Follows a published specification (RFC 3986/6570, Haivision SRT access control). |
| `recalled-docs` | From the maker's public documentation, not re-verified against primary docs or source here. |
| `assumed` | The maker publishes no description; the shape is this kit's assumption. |

An output that cannot carry the service's key correctly is returned as *not
applicable* with a reason, never as a link that silently drops the key.

## Moblin (`source-checked`)

`moblin://?<settings JSON>` with one entry in `streams`. Field-by-field map to
the Swift sources, encoding rules and an example: [moblin-compat.md](moblin-compat.md).
Not applicable for WHIP bearer-token ingests (Moblin's stream JSON has no
field for a token).

## Larix Broadcaster / Larix Grove (`recalled-docs`)

`larix://set/v1?conn[][url]=…&conn[][name]=…&conn[][overwrite]=on`, plus for
SRT/SRTLA `conn[][srtmode]=c`, `conn[][srtlatency]` (ms), `conn[][srtstreamid]`,
`conn[][srtpass]` and `conn[][srtpbkl]`. Values are percent-encoded; brackets
in names are left literal, as in the maker's examples.

- Parameter names come from the maker's public Grove documentation as recalled;
  `data/standards.json` in `irl-commons` only names the `larix://set/v1` prefix.
  Verify against the current Grove documentation before relying on them.
- `srtla://` in a Grove link is not documented for Larix Broadcaster itself
  (another app that reads Grove links is listed as an SRTLA sender).
- Not applicable for WHIP bearer tokens and for RIST secrets: no Grove field
  for either is verified here.

## SRT / SRTLA URL (`spec`)

`srt://host:port?streamid=<encoded>&passphrase=<encoded>&pbkeylen=N`
(or `srtla://`). The stream ID is percent-encoded as **one** query value, so a
Haivision access-control ID (`#!::r=…,m=publish`) keeps its `#` instead of
starting a URL fragment.

**Latency is left out by default.** libsrt's `srt-live-transmit` reads the
URL's `latency` in milliseconds; FFmpeg (and so OBS) reads it in
microseconds. The same URL would mean 1.2 s in one tool and 1.2 ms in the
other. The CLI's `--srt-url-latency ms|us` and the workbench's *Advanced*
panel add it in the unit you choose; the note on the output names the latency
to set in the app otherwise.

Not applicable for RTMP(S), RIST and WHIP ingests.

## NOALBS (`recalled-docs`)

A JSON stanza for `switcher.streamServers` in NOALBS's `config.json`:

```json
{ "switcher": { "streamServers": [ {
  "streamServer": { "type": "OpenIRL", "statsUrl": "…" },
  "name": "…", "priority": 0, "overrideScenes": null, "dependsOn": null, "enabled": true
} ] } }
```

The forge picks the first `stats` entry (in the chosen region) whose shape
NOALBS knows:

| stats `shape` | NOALBS `type` | extra fields |
| --- | --- | --- |
| `srt-live-server` | `SrtLiveServer` | `publisher` |
| `belabox` | `Belabox` | `publisher` |
| `openirl` | `OpenIRL` | none |
| `mediamtx` | `Mediamtx` | none |
| `nginx` | `Nginx` | `application`, `key` |
| `node-media-server` | `NodeMediaServer` | `application`, `key` |
| `xiu` | `Xiu` | `application`, `key` |
| `rist` | `Rist` | none |

Type and field names are from NOALBS's public README and source as recalled
and need verification against the current NOALBS release. Merge the entry into
your config by hand; the stanza is not a whole config file. Not applicable when
no stats entry has a known shape (vendor `x_…` shapes).

## IRLWhatever-style import (`assumed`)

`irlwhatever://import/?name=…&url=…&latency=…`. The maker's only public
statement (in `data/standards.json`) is that its import carries a name,
a URL and an SRT latency; the scheme layout and parameter names are this
kit's assumption. Treat it as an example of a minimal import link, not as a
documented format. Not applicable for WHIP.

## Generic payload (`spec`)

Self-describing JSON (`"format": "stream-service-forged"`, `"private": true`)
with host, port, protocol, URL, stream ID, passphrase or bearer token,
latency and stats URL. It holds the key: it is for passing a configuration
between your own tools, never for publishing.

## Round trip

Every output is read back by `src/parsers.ts`, which imports nothing from the
forge, and each recovered field (protocol, host, port, key, stream ID
template, passphrase, latency, label, stats URL…) is compared with what was
configured (`src/roundtrip.ts`). The key is recovered through the service's
own templates with a reverse RFC 6570 match, so a key that was encoded twice,
truncated or put in the wrong place fails. The workbench's *Round trip* tab
runs the same comparison on a link you edit.

## Where secrets can and cannot appear

| Artefact | Key? | How it is enforced |
| --- | --- | --- |
| Service JSON (catalog, fixtures, pasted) | never | Schema: key positions must be the `{key}` template variable; credential-named query parameters, user-info and secret-named `x_` extensions are rejected. Rules layer: entropy, UUID, JWT, bearer and private-key scans. |
| `.well-known/stream-service` | never | Same validation, plus a scan of the raw body (duplicate JSON keys cannot hide one). |
| Diagnostic export | never | Links are forged again with `REDACTED-KEY` / `REDACTED-PASSPHRASE`, then the text is scanned for every spelling of the real secrets; the export is refused on a match. |
| Validation messages | never | Every message passes through `redactText`. |
| Forged outputs | yes, by design | They are the user's private configuration. |

`tests/security.test.ts` checks this with 250 random canary keys (ASCII,
Unicode, URL-special characters) and 200 injections of a secret into 15
places in service documents.

## Limits worth knowing

- **The entropy rule is a backstop, not the defense.** A literal key that is
  all letters, or shorter than 16 characters, can pass the entropy scan. What
  catches it is structural: wherever the key belongs, the schema requires the
  `{key}` variable.
- **Registrable domains are approximated** with a short built-in suffix list
  (`src/discovery.ts`), not the full Public Suffix List. It only drives
  warnings about literal hosts outside the provider's domain.
- **Nothing was tested against real apps or servers.** All hosts are under
  `example.org` / `example.invalid`; no link was opened on a phone and no QR
  code was scanned with a camera (the QR encoder is checked by an independent
  decoder in the tests).
