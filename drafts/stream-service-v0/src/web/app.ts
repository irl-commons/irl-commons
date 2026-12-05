/**
 * Link Forge workbench: wires the view model to the page. Every string goes
 * in through textContent; the only markup inserted is the QR SVG from
 * src/qr.ts. Credentials live in this module's state and nowhere else.
 */
import { FORMATS, type FormatId, type UserConfig } from "../forge.ts";
import type { ServiceDoc } from "../types.ts";
import type { Problem } from "../validate.ts";
import type { RoundTripRow } from "../roundtrip.ts";
import {
  CATALOG,
  CONFIDENCE_INFO,
  FORMAT_INFO,
  MASK,
  checkServiceJson,
  choices,
  computeView,
  dummyKey,
  dummyPassphrase,
  inspect,
  maskSegments,
  maskText,
  qrFor,
  secretsOf,
  summarize,
  type Choices,
  type View,
} from "./model.ts";

/* ------------------------------------------------------------------ DOM helpers */

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { class?: string; text?: string; attrs?: Record<string, string> } = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text !== undefined) el.textContent = props.text;
  for (const [k, v] of Object.entries(props.attrs ?? {})) el.setAttribute(k, v);
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ICONS = { ok: "M3.5 8.5l3 3 6-7", bad: "M4.5 4.5l7 7M11.5 4.5l-7 7", skip: "M4.5 8h7" } as const;

/** A check, cross or dash drawn as inline SVG: no reliance on font glyphs. */
function icon(kind: keyof typeof ICONS, label?: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", `ic ic-${kind}`);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
  } else svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", ICONS[kind]);
  svg.append(path);
  return svg;
}

/** Fill an element with text, masking every spelling of the secrets when asked. */
function setMasked(el: HTMLElement, text: string, secrets: readonly string[], masked: boolean): void {
  el.replaceChildren();
  for (const seg of maskSegments(text, secrets)) {
    if (!seg.secret) el.append(seg.text);
    else if (masked) el.append(h("span", { class: "s", text: MASK, attrs: { title: "hidden secret", "aria-label": "hidden secret" } }));
    else el.append(h("span", { class: "s-shown", text: seg.text }));
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // file:// pages or older engines: fall back to a temporary selection.
    const ta = h("textarea", { class: "sr", attrs: { "aria-hidden": "true", readonly: "" } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

function flash(btn: HTMLButtonElement, ok: boolean): void {
  const label = btn.dataset.label ?? btn.textContent ?? "Copy";
  btn.dataset.label = label;
  btn.textContent = ok ? "Copied" : "Copy failed";
  btn.classList.toggle("done", ok);
  window.setTimeout(() => {
    btn.textContent = label;
    btn.classList.remove("done");
  }, 1400);
}

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

/* ------------------------------------------------------------------ state */

type Tab = "links" | "inspect" | "json";

interface State {
  serviceId: string; // catalog id, or "custom"
  baseId: string; // catalog entry the editor was last reset to
  doc: ServiceDoc;
  editorText: string;
  editorOk: boolean;
  ingest?: string;
  region?: string;
  host: string;
  name: string;
  label: string;
  latency?: number;
  key: string;
  passphrase: string;
  moblinAbr: boolean;
  moblinDns: NonNullable<UserConfig["moblin"]>["dnsLookupStrategy"];
  srtUrlLatency: NonNullable<UserConfig["srtUrlLatency"]>;
  masked: boolean;
  tab: Tab;
  revealedQr: Set<FormatId>;
  inspectFormat: FormatId;
  inspectText: string | null; // null: follow the forged value
}

const pretty = (doc: unknown) => JSON.stringify(doc, null, 2);
const first = CATALOG.find((c) => c.id === "example-srt-cloud") ?? CATALOG[0];

const state: State = {
  serviceId: first.id,
  baseId: first.id,
  doc: first.doc,
  editorText: pretty(first.doc),
  editorOk: true,
  host: "",
  name: "main",
  label: "",
  key: dummyKey(randomBytes(16)),
  passphrase: dummyPassphrase(randomBytes(3)),
  moblinAbr: true,
  moblinDns: "System",
  srtUrlLatency: "none",
  masked: true,
  tab: "links",
  revealedQr: new Set(),
  inspectFormat: "moblin",
  inspectText: null,
};

const DEFAULT_HOSTS: Record<string, string> = {
  "selfhost-sls-srtla": "relay.home.example.org",
  "selfhost-mediamtx": "192.0.2.10",
};

function userConfig(c: Choices): UserConfig {
  return {
    key: c.needsKey ? state.key : undefined,
    passphrase: c.passphrase === "optional" || c.passphrase === "required" ? state.passphrase || undefined : undefined,
    ingest: c.ingestValue,
    region: c.region,
    host: c.needsHost ? state.host.trim() : undefined,
    name: c.usesName ? state.name.trim() : undefined,
    label: state.label.trim() || undefined,
    latencyMs: c.latency ? state.latency : undefined,
    srtUrlLatency: state.srtUrlLatency,
    moblin: { selected: true, adaptiveBitrate: state.moblinAbr, dnsLookupStrategy: state.moblinDns },
  };
}

/* ------------------------------------------------------------------ elements */

const el = {
  serviceList: $("service-list"),
  jsonDetails: $<HTMLDetailsElement>("json-details"),
  editor: $<HTMLTextAreaElement>("json-editor"),
  jsonStatus: $("json-status"),
  jsonErrors: $("json-errors"),
  ingest: $<HTMLSelectElement>("ingest"),
  region: $<HTMLSelectElement>("region"),
  regionWrap: $("region-wrap"),
  host: $<HTMLInputElement>("host"),
  hostWrap: $("host-wrap"),
  name: $<HTMLInputElement>("name"),
  nameWrap: $("name-wrap"),
  latency: $<HTMLInputElement>("latency"),
  latencyWrap: $("latency-wrap"),
  latencyWhat: $("latency-what"),
  latencyOut: $("latency-out"),
  latencyMin: $("latency-min"),
  latencyMax: $("latency-max"),
  label: $<HTMLInputElement>("label"),
  moblinAbr: $<HTMLInputElement>("moblin-abr"),
  moblinDns: $<HTMLSelectElement>("moblin-dns"),
  srtUrlLatency: $<HTMLSelectElement>("srt-url-latency"),
  key: $<HTMLInputElement>("key"),
  keyWrap: $("key-wrap"),
  pass: $<HTMLInputElement>("pass"),
  passWrap: $("pass-wrap"),
  passWhat: $("pass-what"),
  authNote: $("auth-note"),
  mask: $<HTMLInputElement>("mask"),
  status: $("status"),
  cards: $("link-cards"),
  rtMatrix: $("rt-matrix"),
  inspectFormat: $<HTMLSelectElement>("inspect-format"),
  inspectInput: $<HTMLTextAreaElement>("inspect-input"),
  inspectSummary: $("inspect-summary"),
  inspectRows: $("inspect-rows"),
  inspectParsed: $("inspect-parsed"),
  leaks: $("leaks"),
  serviceJson: $("service-json"),
  wellKnownJson: $("wellknown-json"),
  wellKnownNote: $("wellknown-note"),
  diagJson: $("diag-json"),
};

/* ------------------------------------------------------------------ service picker and editor */

let serviceListKey = "";

function renderServiceList(): void {
  const key = `${state.serviceId}|${state.editorOk}|${state.serviceId === "custom" ? state.doc.name + state.doc.ingest.length : ""}`;
  if (key === serviceListKey) return;
  serviceListKey = key;
  const items: { id: string; name: string; tags: string[]; proto: string }[] = CATALOG.map((c) => ({ id: c.id, name: c.name, tags: [c.deployment, c.published_by], proto: c.protocols.join(" · ") }));
  if (state.serviceId === "custom") items.push({ id: "custom", name: `Custom JSON${state.editorOk ? ` · ${state.doc.name}` : ""}`, tags: ["edited"], proto: state.editorOk ? state.doc.ingest.map((i) => i.protocol).join(" · ") : "not valid yet" });
  el.serviceList.replaceChildren(
    ...items.map((it) => {
      const checked = it.id === state.serviceId;
      const b = h(
        "button",
        { class: "svc", attrs: { type: "button", role: "radio", "aria-checked": String(checked), tabindex: checked ? "0" : "-1", "data-id": it.id } },
        h("span", { class: "svc-name", text: it.name }),
        h("span", { class: "svc-meta" }, ...it.tags.map((t) => h("span", { class: "tag", text: t }))),
        h("span", { class: "svc-proto", text: it.proto }),
      );
      return b;
    }),
  );
}

function selectService(id: string): void {
  const entry = CATALOG.find((c) => c.id === id);
  if (!entry) return;
  state.serviceId = id;
  state.baseId = id;
  state.doc = entry.doc;
  state.editorText = pretty(entry.doc);
  state.editorOk = true;
  state.ingest = undefined;
  state.region = undefined;
  state.latency = undefined;
  state.name = "main";
  state.label = "";
  state.host = DEFAULT_HOSTS[id] ?? "";
  state.inspectText = null;
  el.editor.value = state.editorText;
  render();
}

function problemItem(p: Problem, warn: boolean): HTMLLIElement {
  return h("li", { class: warn ? "warn" : "" }, h("span", { class: "layer", text: warn ? "warning" : p.layer }), h("code", { text: p.path || "/" }), " ", p.message);
}

function onEditorInput(): void {
  state.editorText = el.editor.value;
  const r = checkServiceJson(state.editorText);
  el.jsonErrors.replaceChildren();
  if (r.syntax) {
    el.jsonStatus.className = "json-status bad";
    el.jsonStatus.textContent = `JSON syntax error at line ${r.syntax.line}, column ${r.syntax.column}: ${r.syntax.message}`;
  } else if (!r.ok) {
    el.jsonStatus.className = "json-status bad";
    el.jsonStatus.textContent = `${r.errors.length} problem${r.errors.length === 1 ? "" : "s"}: not a valid stream-service v0 document`;
    el.jsonErrors.append(...r.errors.slice(0, 40).map((p) => problemItem(p, false)));
  } else {
    el.jsonStatus.className = "json-status ok";
    el.jsonStatus.textContent = `Valid stream-service v0 document${r.warnings.length ? ` · ${r.warnings.length} warning${r.warnings.length === 1 ? "" : "s"}` : ""}`;
  }
  el.jsonErrors.append(...r.warnings.map((p) => problemItem(p, true)));
  const base = CATALOG.find((c) => c.id === state.baseId);
  const unchanged = base !== undefined && r.ok && JSON.stringify(r.doc) === JSON.stringify(base.doc);
  state.serviceId = unchanged ? state.baseId : "custom";
  state.editorOk = r.ok;
  if (r.ok && r.doc) {
    state.doc = r.doc;
    state.inspectText = null;
  }
  render();
}

/* ------------------------------------------------------------------ connection form */

function fillSelect(sel: HTMLSelectElement, opts: readonly { value: string; label: string }[], value: string | undefined): void {
  const same = sel.options.length === opts.length && opts.every((o, i) => sel.options[i].value === o.value && sel.options[i].text === o.label);
  if (!same) sel.replaceChildren(...opts.map((o) => h("option", { text: o.label, attrs: { value: o.value } })));
  if (value !== undefined) sel.value = value;
}

function renderForm(c: Choices): void {
  fillSelect(el.ingest, c.ingests, c.ingestValue);
  el.regionWrap.hidden = c.needsHost;
  fillSelect(el.region, c.regions, c.region);
  el.hostWrap.hidden = !c.needsHost;
  if (el.host.value !== state.host) el.host.value = state.host;
  el.nameWrap.hidden = !c.usesName;
  if (el.name.value !== state.name) el.name.value = state.name;
  if (el.label.value !== state.label) el.label.value = state.label;
  el.latencyWrap.hidden = !c.latency;
  if (c.latency) {
    el.latency.min = String(c.latency.min);
    el.latency.max = String(c.latency.max);
    const v = state.latency ?? c.latency.default;
    el.latency.value = String(v);
    el.latencyWhat.textContent = c.latency.what;
    el.latencyOut.textContent = `${v} ms`;
    el.latencyMin.textContent = `${c.latency.min} ms`;
    el.latencyMax.textContent = `${c.latency.max} ms`;
  }
  el.keyWrap.hidden = !c.needsKey;
  el.passWrap.hidden = !(c.passphrase === "optional" || c.passphrase === "required");
  el.passWhat.textContent = c.passphrase === "required" ? "SRT passphrase (required, 10-79 characters)" : "SRT passphrase (optional)";
  if (el.key.value !== state.key) el.key.value = state.key;
  if (el.pass.value !== state.passphrase) el.pass.value = state.passphrase;
  const auth = state.doc.auth;
  const keyWhere = c.passphrase === "key" ? "The key is the RIST secret for this ingest." : c.ingest.key_in === "bearer" ? "The key is sent as a WHIP bearer token." : "";
  el.authNote.textContent = [auth.key === "none" ? "This service needs no key." : `Key: ${auth.key}${auth.get_key ? ` (get it at ${auth.get_key})` : ""}.`, keyWhere, auth.note ?? ""]
    .filter(Boolean)
    .join(" ");
}

/* ------------------------------------------------------------------ outputs */

function renderStatus(view: View | null): void {
  const msgs: HTMLElement[] = [];
  if (!state.editorOk) msgs.push(h("div", { class: "msg msg-bad", text: "The edited service JSON is not valid: outputs below are for the last valid version." }));
  if (view && !view.ok) msgs.push(h("div", { class: "msg msg-bad", text: view.error }));
  if (view?.ok) for (const w of view.result.warnings) msgs.push(h("div", { class: "msg msg-warn", text: w }));
  el.status.replaceChildren(...msgs);
}

function renderCards(view: Extract<View, { ok: true }>, secrets: readonly string[]): void {
  const summary = new Map(summarize(view.report).map((s) => [s.format, s]));
  el.cards.replaceChildren(
    ...FORMATS.map((f) => {
      const info = FORMAT_INFO[f];
      const forged = view.result.links[f];
      if (!forged.ok) {
        return h(
          "article",
          { class: "card link-card na", attrs: { "data-format": f } },
          h("div", { class: "lc-main" }, h("div", { class: "lc-head" }, h("h3", { text: info.title }), h("span", { class: "conf conf-na", text: "not applicable" })), h("p", { class: "na-reason", text: forged.reason })),
        );
      }
      const pre = h("pre", { class: "code", attrs: { "aria-label": `${info.title} output` } });
      setMasked(pre, forged.value, secrets, state.masked);
      const copy = h("button", { class: "copy", text: "Copy", attrs: { type: "button", "data-copy-format": f } });
      const rt = summary.get(f);
      const rtChip = rt
        ? h("span", { class: `rt-chip${rt.ok === rt.total ? "" : " bad"}`, text: `round trip ${rt.ok}/${rt.total}`, attrs: { title: "Fields recovered by the independent parser" } })
        : null;
      let qrPart: HTMLElement | null = null;
      if (info.qr) {
        const revealed = !state.masked || state.revealedQr.has(f);
        if (!revealed) {
          qrPart = h(
            "div",
            { class: "lc-qr lc-qr-off" },
            h("div", { class: "qr-hidden" }, h("span", { text: "QR hidden: it carries your key" }), h("button", { text: "Show QR", attrs: { type: "button", "data-qr-show": f } })),
          );
        } else {
          const q = qrFor(forged.value, `${info.title} QR code`);
          const box = h("div", { class: "qr-box", attrs: { role: "img", "aria-label": `${info.title} QR code` } });
          if ("svg" in q) {
            // toSvg output: one <svg> with escaped <title>, a rect and a path. No scripts, styles or links.
            box.innerHTML = q.svg;
          } else box.textContent = q.error;
          qrPart = h(
            "div",
            { class: "lc-qr" },
            box,
            "svg" in q ? h("span", { class: "qr-meta", text: `version ${q.version} · ECC ${q.ecc} · ${new TextEncoder().encode(forged.value).length} bytes` }) : null,
            state.masked ? h("button", { class: "quiet", text: "Hide QR", attrs: { type: "button", "data-qr-hide": f } }) : null,
          );
        }
      }
      return h(
        "article",
        { class: "card link-card", attrs: { "data-format": f } },
        h(
          "div",
          { class: "lc-main" },
          h(
            "div",
            { class: "lc-head" },
            h("h3", { text: info.title }),
            h("span", { class: `conf conf-${forged.confidence}`, text: forged.confidence, attrs: { title: CONFIDENCE_INFO[forged.confidence] ?? "" } }),
            rtChip,
          ),
          h("p", { class: "lc-what", text: info.what }),
          pre,
          h("div", { class: "lc-actions" }, copy, h("span", { class: "lc-len", text: `${forged.value.length} characters` })),
          forged.notes.length ? h("ul", { class: "notes" }, ...forged.notes.map((n) => h("li", { text: n }))) : null,
        ),
        qrPart,
      );
    }),
  );
}

function rowEl(r: RoundTripRow, secrets: readonly string[]): HTMLTableRowElement {
  const exp = h("td", { class: "v" });
  const act = h("td", { class: "v" });
  setMasked(exp, r.expected || "(none)", r.secret ? secrets : [], state.masked);
  setMasked(act, r.actual || "(none)", r.secret ? secrets : [], state.masked);
  return h(
    "tr",
    { class: r.ok ? "" : "bad" },
    h("td", { text: r.field }),
    exp,
    act,
    h("td", {}, h("span", { class: `mark ${r.ok ? "ok" : "bad"}` }, icon(r.ok ? "ok" : "bad", r.ok ? "matches" : "differs"))),
  );
}

function renderInspector(view: Extract<View, { ok: true }>, cfg: UserConfig, secrets: readonly string[]): void {
  const sums = summarize(view.report);
  const okFormats = FORMATS.filter((f) => view.result.links[f].ok);
  // The user's pick stays remembered; an output this service cannot produce falls back for now.
  const format: FormatId = okFormats.includes(state.inspectFormat) ? state.inspectFormat : (okFormats[0] ?? "generic");
  el.rtMatrix.replaceChildren(
    ...FORMATS.map((f) => {
      const s = sums.find((x) => x.format === f);
      const cls = !s ? "rt-cell skip" : s.ok === s.total ? "rt-cell" : "rt-cell bad";
      return h(
        "button",
        { class: cls, attrs: { type: "button", "data-inspect": f, "aria-current": String(f === format), ...(s ? {} : { disabled: "" }) } },
        h("b", { text: FORMAT_INFO[f].title }),
        h("span", {}, s ? icon(s.ok === s.total ? "ok" : "bad") : icon("skip"), s ? ` ${s.ok}/${s.total} fields` : " not applicable"),
      );
    }),
  );
  fillSelect(
    el.inspectFormat,
    okFormats.map((f) => ({ value: f, label: FORMAT_INFO[f].title })),
    format,
  );
  const forged = view.result.links[format];
  if (!forged.ok) return;
  const text = state.inspectText ?? forged.value;
  // A textarea cannot mask part of its text: while secrets are hidden it shows
  // the masked form and swaps in the real text only while focused for editing.
  if (document.activeElement !== el.inspectInput) {
    const shown = state.masked ? maskText(text, secrets) : text;
    if (el.inspectInput.value !== shown) el.inspectInput.value = shown;
  }
  const ins = inspect(state.doc, cfg, view.result, format, text);
  const bad = ins.rows.filter((r) => !r.ok).length;
  el.inspectSummary.className = `inspect-summary ${bad ? "bad" : "ok"}`;
  el.inspectSummary.textContent = bad
    ? `${bad} of ${ins.rows.length} fields differ from what you configured${ins.edited ? " (edited)" : ""}`
    : `All ${ins.rows.length} fields recovered exactly${ins.edited ? " (your edit kept every field)" : ""}`;
  el.inspectRows.replaceChildren(...ins.rows.map((r) => rowEl(r, secrets)));
  setMasked(el.inspectParsed, ins.parseError ? `parse error: ${ins.parseError}` : JSON.stringify(ins.parsed, null, 2), secrets, state.masked);
}

function renderJsonTab(view: Extract<View, { ok: true }>, secrets: readonly string[]): void {
  el.leaks.replaceChildren(
    ...view.leaks.map((l) =>
      h(
        "li",
        { class: l.state },
        h("span", { class: "dot" }, icon(l.state === "clean" ? "ok" : l.state === "leak" ? "bad" : "skip")),
        h("b", { text: `${l.target}: ${l.state === "clean" ? "key not present" : l.state === "leak" ? "SECRET FOUND" : "not scanned"}` }),
        h("small", { text: l.detail }),
      ),
    ),
  );
  setMasked(el.serviceJson, view.serviceJson, secrets, state.masked);
  if (view.wellKnown.ok) {
    el.wellKnownNote.textContent = "What this provider would serve as application/json from its own origin (RFC 8615), byte for byte.";
    setMasked(el.wellKnownJson, view.wellKnown.text, secrets, state.masked);
  } else {
    el.wellKnownNote.textContent = `Not applicable: ${view.wellKnown.reason}.`;
    el.wellKnownJson.textContent = "";
  }
  el.wellKnownJson.hidden = !view.wellKnown.ok;
  setMasked(el.diagJson, view.diagnostics.ok ? view.diagnostics.text : `refused: ${view.diagnostics.reason}`, secrets, state.masked);
}

let lastView: View | null = null;

function render(): void {
  const c = choices(state.doc, state.ingest, state.region);
  state.ingest = c.ingestValue;
  state.region = c.region;
  if (c.latency && state.latency !== undefined && (state.latency < c.latency.min || state.latency > c.latency.max)) state.latency = undefined;
  renderServiceList();
  renderForm(c);
  const cfg = userConfig(c);
  const secrets = secretsOf(cfg);
  const view = computeView(state.doc, cfg);
  lastView = view;
  renderStatus(view);
  const tabLinks = $("tab-links");
  tabLinks.replaceChildren("Links");
  if (view.ok) {
    renderCards(view, secrets);
    renderInspector(view, cfg, secrets);
    renderJsonTab(view, secrets);
    const bad = view.report.rows.filter((r) => !r.ok).length;
    const tabInspect = $("tab-inspect");
    tabInspect.replaceChildren(
      "Round trip",
      h("span", { class: "tab-long", text: " inspector" }),
      h("span", { class: `tab-count${bad ? " bad" : ""}` }, icon(bad ? "bad" : "ok"), String(bad || view.report.rows.length)),
    );
    const leak = view.leaks.some((l) => l.state === "leak");
    $("tab-json").replaceChildren(
      "Service JSON",
      h("span", { class: "tab-long", text: " & export" }),
      h("span", { class: `tab-count${leak ? " bad" : ""}` }, icon(leak ? "bad" : "ok"), leak ? "leak" : h("span", { class: "tab-long", text: "no key" })),
    );
  } else {
    el.cards.replaceChildren(h("div", { class: "card" }, h("p", { class: "na-reason", text: "Nothing to forge yet: fix the problem above." })));
  }
}

/* ------------------------------------------------------------------ tabs and theme */

function setTab(tab: Tab, focus = false): void {
  state.tab = tab;
  for (const t of ["links", "inspect", "json"] as Tab[]) {
    const btn = $(`tab-${t}`);
    const on = t === tab;
    btn.setAttribute("aria-selected", String(on));
    btn.tabIndex = on ? 0 : -1;
    $(`panel-${t}`).hidden = !on;
    if (on && focus) btn.focus();
  }
}

type Theme = "auto" | "light" | "dark";
const THEME_KEY = "link-forge-theme"; // the only thing this page stores

function setTheme(theme: Theme, save: boolean): void {
  document.documentElement.dataset.theme = theme;
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-theme-set]")) b.setAttribute("aria-pressed", String(b.dataset.themeSet === theme));
  if (save) {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* storage blocked: theme just isn't remembered */
    }
  }
}

/* ------------------------------------------------------------------ events */

function bind(): void {
  el.serviceList.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-id]");
    if (b && b.dataset.id !== "custom") selectService(b.dataset.id!);
  });
  el.serviceList.addEventListener("keydown", (e) => {
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const ids = CATALOG.map((c) => c.id);
    const i = Math.max(0, ids.indexOf(state.serviceId));
    const next = ids[(i + (e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : ids.length - 1)) % ids.length];
    selectService(next);
    el.serviceList.querySelector<HTMLButtonElement>(`[data-id="${next}"]`)?.focus();
  });

  let editorTimer = 0;
  el.editor.addEventListener("input", () => {
    window.clearTimeout(editorTimer);
    editorTimer = window.setTimeout(onEditorInput, 120);
  });
  $("json-format").addEventListener("click", () => {
    try {
      el.editor.value = pretty(JSON.parse(el.editor.value));
    } catch {
      /* leave it: the status line already shows the syntax error */
    }
    onEditorInput();
  });
  $("json-reset").addEventListener("click", () => selectService(state.baseId));

  el.ingest.addEventListener("change", () => {
    state.ingest = el.ingest.value;
    state.latency = undefined;
    state.inspectText = null;
    render();
  });
  el.region.addEventListener("change", () => {
    state.region = el.region.value;
    state.inspectText = null;
    render();
  });
  const text = (input: HTMLInputElement, set: (v: string) => void) =>
    input.addEventListener("input", () => {
      set(input.value);
      state.inspectText = null;
      render();
    });
  text(el.host, (v) => (state.host = v));
  text(el.name, (v) => (state.name = v));
  text(el.label, (v) => (state.label = v));
  text(el.key, (v) => (state.key = v));
  text(el.pass, (v) => (state.passphrase = v));
  el.latency.addEventListener("input", () => {
    state.latency = Number(el.latency.value);
    state.inspectText = null;
    render();
  });
  el.moblinAbr.addEventListener("change", () => {
    state.moblinAbr = el.moblinAbr.checked;
    render();
  });
  el.moblinDns.addEventListener("change", () => {
    state.moblinDns = el.moblinDns.value as State["moblinDns"];
    render();
  });
  el.srtUrlLatency.addEventListener("change", () => {
    state.srtUrlLatency = el.srtUrlLatency.value as State["srtUrlLatency"];
    render();
  });

  $("key-new").addEventListener("click", () => {
    state.key = dummyKey(randomBytes(16));
    state.inspectText = null;
    render();
  });
  $("pass-new").addEventListener("click", () => {
    state.passphrase = dummyPassphrase(randomBytes(3));
    state.inspectText = null;
    render();
  });
  $("clear-secrets").addEventListener("click", () => {
    state.key = "";
    state.passphrase = "";
    state.inspectText = null;
    render();
  });
  $("cred-form").addEventListener("submit", (e) => e.preventDefault());
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-reveal]")) {
    b.addEventListener("click", () => {
      const input = $<HTMLInputElement>(b.dataset.reveal!);
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      b.textContent = show ? "Hide" : "Show";
      b.setAttribute("aria-pressed", String(show));
    });
  }

  el.mask.addEventListener("change", () => {
    state.masked = el.mask.checked;
    state.revealedQr.clear();
    render();
  });

  el.cards.addEventListener("click", async (e) => {
    const t = e.target as HTMLElement;
    const copyBtn = t.closest<HTMLButtonElement>("[data-copy-format]");
    if (copyBtn && lastView?.ok) {
      const forged = lastView.result.links[copyBtn.dataset.copyFormat as FormatId];
      if (forged.ok) flash(copyBtn, await copyText(forged.value));
      return;
    }
    const show = t.closest<HTMLButtonElement>("[data-qr-show]");
    if (show) {
      state.revealedQr.add(show.dataset.qrShow as FormatId);
      render();
      return;
    }
    const hide = t.closest<HTMLButtonElement>("[data-qr-hide]");
    if (hide) {
      state.revealedQr.delete(hide.dataset.qrHide as FormatId);
      render();
    }
  });

  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
    b.addEventListener("click", async () => {
      if (!lastView?.ok) return;
      const which = b.dataset.copy;
      const v = lastView;
      const text = which === "service" ? v.serviceJson : which === "wellknown" ? (v.wellKnown.ok ? v.wellKnown.text : "") : v.diagnostics.ok ? v.diagnostics.text : "";
      if (text) flash(b, await copyText(text));
    });
  }

  const tabs: Tab[] = ["links", "inspect", "json"];
  for (const t of tabs) {
    const btn = $(`tab-${t}`);
    btn.addEventListener("click", () => setTab(t));
    btn.addEventListener("keydown", (e) => {
      const i = tabs.indexOf(state.tab);
      if (e.key === "ArrowRight") setTab(tabs[(i + 1) % tabs.length], true);
      else if (e.key === "ArrowLeft") setTab(tabs[(i + tabs.length - 1) % tabs.length], true);
      else if (e.key === "Home") setTab(tabs[0], true);
      else if (e.key === "End") setTab(tabs[tabs.length - 1], true);
      else return;
      e.preventDefault();
    });
  }

  el.rtMatrix.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-inspect]");
    if (!b || b.disabled) return;
    state.inspectFormat = b.dataset.inspect as FormatId;
    state.inspectText = null;
    render();
  });
  el.inspectFormat.addEventListener("change", () => {
    state.inspectFormat = el.inspectFormat.value as FormatId;
    state.inspectText = null;
    render();
  });
  el.inspectInput.addEventListener("focus", () => {
    if (!lastView?.ok) return;
    const forged = lastView.result.links[el.inspectFormat.value as FormatId];
    if (forged?.ok) el.inspectInput.value = state.inspectText ?? forged.value;
  });
  el.inspectInput.addEventListener("blur", () => render());
  el.inspectInput.addEventListener("input", () => {
    state.inspectText = el.inspectInput.value;
    render();
  });
  $("inspect-reset").addEventListener("click", () => {
    state.inspectText = null;
    el.inspectInput.value = "";
    render();
  });

  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-theme-set]")) b.addEventListener("click", () => setTheme(b.dataset.themeSet as Theme, true));
}

/* ------------------------------------------------------------------ start */

function start(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(THEME_KEY);
  } catch {
    saved = null;
  }
  setTheme(saved === "light" || saved === "dark" ? saved : "auto", false);
  el.editor.value = state.editorText;
  el.mask.checked = state.masked;
  bind();
  onEditorInput();
  setTab("links");
  // Test hooks for the headless screenshot script; reads only, no secrets.
  (window as unknown as { linkForge: unknown }).linkForge = {
    ready: true,
    roundTripOk: () => (lastView?.ok ? lastView.report.ok : false),
    leaks: () => (lastView?.ok ? lastView.leaks.map((l) => l.state) : []),
  };
}

start();
