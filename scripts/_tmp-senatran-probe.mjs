// TEMPORÁRIO: inspeciona a aba do SENATRAN (porta 9333) — URL e texto visível. Somente leitura.
import WebSocket from "ws";

const lista = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const aba = lista.find((t) => t.type === "page" && /senatran/i.test(t.url));
if (!aba) {
  console.log("aba do SENATRAN não encontrada:", lista.map((t) => t.url));
  process.exit(0);
}
const ws = new WebSocket(aba.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let id = 0;
const call = (method, params = {}) =>
  new Promise((resolve) => {
    const my = ++id;
    const on = (m) => {
      const j = JSON.parse(m.toString());
      if (j.id === my) {
        ws.off("message", on);
        resolve(j.result);
      }
    };
    ws.on("message", on);
    ws.send(JSON.stringify({ id: my, method, params }));
  });

const url = await call("Runtime.evaluate", { expression: "location.href", returnByValue: true });
console.log("URL:", url?.result?.value);
const txt = await call("Runtime.evaluate", {
  expression: "document.body ? document.body.innerText.slice(0, 1500) : ''",
  returnByValue: true,
});
console.log("TEXTO:\n", txt?.result?.value);
ws.close();
