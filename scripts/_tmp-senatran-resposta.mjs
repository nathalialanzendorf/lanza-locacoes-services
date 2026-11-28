// TEMPORÁRIO: clica numa linha (placa) no portal SENATRAN e mostra a ESTRUTURA das respostas JSON de infrações.
// Não imprime valores pessoais nem tokens. Somente leitura.
// Uso: node scripts/_tmp-senatran-resposta.mjs BBV6A91
import WebSocket from "ws";

const placa = process.argv[2] || "";
const lista = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const aba = lista.find((t) => t.type === "page" && /senatran/i.test(t.url));
if (!aba) throw new Error("aba do SENATRAN não encontrada");
const ws = new WebSocket(aba.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let id = 0;
const pend = new Map();
const respostas = new Map(); // requestId -> url
const resumos = [];

const limpaUrl = (u) => u.replace(/recaptchaToken=[^&]+/, "recaptchaToken=<omitido>");
const estrutura = (v, d = 0) => {
  if (d > 3) return "…";
  if (Array.isArray(v)) return v.length ? `[${v.length}x ${estrutura(v[0], d + 1)}]` : "[]";
  if (v && typeof v === "object") {
    return "{" + Object.keys(v).map((k) => `${k}:${estrutura(v[k], d + 1)}`).join(", ") + "}";
  }
  if (typeof v === "string") return v.length > 40 ? "str" : `"${v}"`.replace(/[0-9]{8,}/g, "#");
  return typeof v;
};

ws.on("message", async (m) => {
  const j = JSON.parse(m.toString());
  if (j.id && pend.has(j.id)) { pend.get(j.id)(j.result); pend.delete(j.id); }
  if (j.method === "Network.responseReceived") {
    const u = j.params.response.url;
    if (/portalservicos-ws/.test(u)) respostas.set(j.params.requestId, u);
  }
  if (j.method === "Network.loadingFinished" && respostas.has(j.params.requestId)) {
    const rid = j.params.requestId;
    const u = respostas.get(rid);
    respostas.delete(rid);
    const body = await call("Network.getResponseBody", { requestId: rid });
    let txt = body?.body || "";
    try {
      const data = JSON.parse(txt);
      resumos.push(`${limpaUrl(u).replace(/https:\/\/[^/]+/, "")}\n   estrutura: ${estrutura(data)}`);
    } catch {
      resumos.push(`${limpaUrl(u).replace(/https:\/\/[^/]+/, "")}\n   (não JSON, ${txt.length} chars)`);
    }
  }
});
const call = (method, params = {}) =>
  new Promise((res) => { const my = ++id; pend.set(my, res); ws.send(JSON.stringify({ id: my, method, params })); });

await call("Network.enable", {});
const expr = `(() => {
  const alvo = ${JSON.stringify(placa)};
  const el = [...document.querySelectorAll('a,button,span,div,td,tr,li')]
    .filter(e => (e.innerText || '').includes(alvo) && (e.innerText||'').length < 200)
    .pop();
  if (!el) return 'nao achou ' + alvo;
  el.click();
  return 'clicou ' + el.tagName;
})()`;
const r = await call("Runtime.evaluate", { expression: expr, returnByValue: true });
console.log(r?.result?.value);
await new Promise((res) => setTimeout(res, 6000));
const u = await call("Runtime.evaluate", { expression: "location.href", returnByValue: true });
console.log("URL:", u?.result?.value);
console.log(resumos.join("\n") || "(sem respostas JSON da API)");
ws.close();
