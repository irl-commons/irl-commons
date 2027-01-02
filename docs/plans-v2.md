# Plans v2

A plan can allow phone tethering while restricting routers or continuous video.
Upload and download may also have different limits. These are separate facts,
each checked against a carrier page on its own date.

Every fact has `value`, `source` (an https URL) and `checked_on` (YYYY-MM-DD).
`source_quote` is an optional short excerpt, limited to 300 characters; `note`
records scope or uncertainty in your own words. Null means the cited page did
not establish the value. It never means permission or an unlimited allowance.
A use rule can instead say `unknown` when the page addresses it but leaves the
answer unclear or contradictory; show both as not known. Required fact objects
prevent an omitted field from silently becoming permission.

`data_cap_gb` is the monthly domestic allowance in decimal GB, or the literal
`"unlimited"` when the carrier explicitly says so. That does not promise full
speed forever: read its note and priority terms. `max_down_mbps` and
`max_up_mbps` are plan ceilings. `throttle_down_kbps` and `throttle_up_kbps`
are domestic on-device speeds after the allowance. Do not copy a hotspot,
video-only or network-specific limit into a plan-wide speed field, or assign
an unspecified direction to upload or download. `hotspot_gb` describes the
included monthly high-speed allowance, not a separately purchased add-on.

`hotspot` covers phone sharing including USB; `router_or_modem` covers moving
the SIM to another device; `continuous_video` covers uploading or broadcasting,
not watching video. Each rule accepts `allowed`, `limited`, `banned`, `unknown`
or null. Roaming routing accepts `home-routed`, `hub-breakout`,
`local-breakout` or null. Measured routing needs country-pair, visited network
and exit ASN evidence; the current examples make no routing claim.

## Migrating from v1

This is a breaking schema change. The shipped v1 carrier list was empty, so
there are no published plan rows to rewrite. Existing validation examples have
been migrated and the exported JSON Schema is regenerated. Consumers with
local rows should use these rules, then validate and recheck their sources:

| Old field | V2 field and treatment |
| --- | --- |
| `data_cap_gb` | Wrap in a fact; v1 null meant unlimited, so use `value: "unlimited"` only if the source supports it. Otherwise null. |
| `throttle_after_cap_kbps` | Recheck its direction before filling `throttle_down_kbps`; never invent an upload value. |
| `tethering_allowed` | Map true/false to `hotspot` allowed/banned, and null to null. This establishes neither router nor broadcast permission. |
| `roaming_routing` | Wrap a known value; old unknown becomes null. Hub breakout is now distinct. |
| `source_url`, plan `checked_on` | Copy to each fact only where that source and date actually support the fact. Remove the old plan-level fields. |
| New ceiling, priority, hotspot allowance and use-rule fields | Read an official source. Use null with that source and the actual check date where it establishes no value. |

Carrier shape and ids stay stable. Carrier `checked_on` is the last full pass;
plan freshness uses each fact's date independently (90 days). Rechecking the
carrier or another fact must not refresh old plan terms. Consumers hide stale
plan facts and retain their source and date for inspection.

## Current examples

The six examples are a small, unranked source sample, not a market survey or
buying recommendation. Sources were read on 2027-01-01; no prices are recorded.
For the German networks it is the plan each carrier calls L, for T-Mobile and
AT&T a plan from the middle of the range, and for Verizon the plan already
listed. They describe the linked pages, not every promotion or account variant.

How the less obvious values were read:

- **Hotspot:** Telekom and Vodafone allow it for your own private use and rule
  out hotspots run as a business. o2 rules out a hotspot for other people even
  for free, so its value is `limited`. Verizon sells hotspot data separately.
- **Router or modem:** Verizon names routers and modems and rules them out.
  Telekom, Vodafone, T-Mobile and AT&T write about devices without settling
  whether the SIM may go into a router, so the value is `unknown`. o2's
  documents don't mention it, so the value is null.
- **Continuous video:** Verizon lists uploading and streaming video as a
  permitted use. AT&T lists continuous web camera broadcasts as a prohibited
  one. o2 rules out permanent connections used like a leased line and doesn't
  say whether a long stream counts as one, so the value is `unknown`. Telekom,
  Vodafone and T-Mobile don't mention live video, so the value is null. Neither
  `unknown` nor null is a permission.
- **Speeds:** the German sheets state estimated maximum rates. T-Mobile's
  typical speeds and Verizon's 5G Ultra Wideband limit are not plan-wide
  ceilings. After 500 GB a month Verizon states up to 4 Mbps without separating
  direction, so both throttle values stay null.
- **Versions:** Telekom's product sheet is dated 2025-04-01, Vodafone's
  2026-07-16 and o2's June 2026. Verizon's page was last updated on 2026-12-15.

The `sim` word uses 3GPP TR 21.905 V19.2.0: clause 3 distinguishes UICC
and USIM, and clause 4 expands SIM. The plain explanation preserves that
distinction without implying the removable card and its application are the
same thing.
