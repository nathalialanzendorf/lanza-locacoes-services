// TEMPORÁRIO: clica num elemento pelo texto no portal SENATRAN e lista as chamadas de API. Somente navegação.
// Uso: node scripts/_tmp-senatran-clica.mjs "POR VEÍCULO"
import WebSocket from "ws";

const alvo = process.argv[2] || "";
const lista = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const aba = lista.find((t) => t.type === "page" && /senatran/i.test(t.url));
if (!aba) throw new Error("aba do SENATRAN não encontrada");
const ws = new WebSocket(aba.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let id = 0;
const pend = new Map();
const reqs = [];
ws.on("message", (m) => {
  const j = JSON.parse(m.toString());
  if (j.id && pend.has(j.id)) { pend.get(j.id)(j.result); pend.delete(j.id); }
  if (j.method === "Network.requestWillBeSent") {
    const u = j.params.request.url;
    if (/\.(js|css|png|svg|woff2?|ico)(\?|$)/i.test(u) || /google|gtm|analytics|cdn|fonts/i.test(u)) return;
    const body = j.params.request.postData ? " BODY:" + j.params.request.postData.slice(0, 300) : "";
    reqs.push(j.params.request.method + " " + u + body);
  }
});
const call = (method, params = {}) =>
  new Promise((res) => { const my = ++id; pend.set(my, res); ws.send(JSON.stringify({ id: my, method, params })); });

await call("Network.enable", {});
const expr = `(() => {
  const alvo = ${JSON.stringify(alvo)};
  const el = [...document.querySelectorAll('a,button,span,div,label,li')]
    .filter(e => (e.innerText || '').trim().toUpperCase().includes(alvo.toUpperCase()) && (e.innerText||'').trim().length < 60)
    .pop();
  if (!el) return 'nao achou: ' + alvo;
  el.click();
  return 'clicou ' + el.tagName + ': ' + (el.innerText||'').trim().slice(0, 40);
})()`;
const r = await call("Runtime.evaluate", { expression: expr, returnByValue: true });
console.log(r?.result?.value);
await new Promise((res) => setTimeout(res, 4000));
const u = await call("Runtime.evaluate", { expression: "location.href", returnByValue: true });
console.log("URL:", u?.result?.value);
console.log(reqs.join("\n") || "(sem chamadas de API)");
ws.close();
