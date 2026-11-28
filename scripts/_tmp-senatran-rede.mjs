// TEMPORÁRIO: clica em INFRAÇÕES no portal SENATRAN e lista as chamadas de rede (somente leitura).
import WebSocket from "ws";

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
    if (!/\.(js|css|png|svg|woff2?|ico)(\?|$)/i.test(u)) reqs.push(j.params.request.method + " " + u);
  }
});
const call = (method, params = {}) => new Promise((res) => { const my = ++id; pend.set(my, res); ws.send(JSON.stringify({ id: my, method, params })); });

await call("Network.enable", {});
await call("Runtime.evaluate", {
  expression: `(() => {
    const el = [...document.querySelectorAll('a,button,div,span,h2,h3')].filter(e => /^\\s*INFRAÇÕES\\s*$/i.test(e.innerText||'') ).pop();
    if (!el) return 'nao achou';
    el.click(); return 'clicou: ' + el.tagName;
  })()`,
  returnByValue: true,
}).then((r) => console.log(r?.result?.value));
await new Promise((r) => setTimeout(r, 4000));
const url = await call("Runtime.evaluate", { expression: "location.href", returnByValue: true });
console.log("URL agora:", url?.result?.value);
console.log("Chamadas (sem estáticos):");
console.log(reqs.filter((u) => !/google|gtm|analytics|cdn|fonts/i.test(u)).join("\n"));
ws.close();
