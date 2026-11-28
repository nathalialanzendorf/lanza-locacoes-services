/**
 * Captura as chamadas de consulta do site DETRAN (backend.detran.sc.gov.br/transito-api)
 * na aba do Chrome do perfil do script ([::1]:9222). Só leitura.
 * Authorization e o token do captcha são mostrados só pelo tamanho.
 * Uso: npx tsx scripts/_tmp-capturar-consulta.ts [segundos]
 */
import WebSocket from "ws";

const segundos = Number(process.argv[2] ?? "180");

const lista = (await (await fetch("http://[::1]:9222/json/list")).json()) as {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}[];
const alvo = lista.find((t) => t.type === "page" && t.url.includes("servicos.detran.sc.gov.br"));
if (!alvo) {
  console.log("Nenhuma aba do DETRAN encontrada.");
  process.exit(1);
}
console.log(`Capturando por ${segundos}s na aba: ${alvo.url}`);
console.log("Agora clique em consultar no site.\n");

const ws = new WebSocket(alvo.webSocketDebuggerUrl);
await new Promise<void>((ok, err) => {
  ws.once("open", () => ok());
  ws.once("error", err);
});

let seq = 0;
const send = (method: string, params: object = {}) => ws.send(JSON.stringify({ id: ++seq, method, params }));
send("Network.enable", { maxPostDataSize: 65536 });

const pedidos = new Map<string, { url: string; method: string; headers: Record<string, string> }>();

const redigirUrl = (url: string) =>
  url.replace(/([?&](c|captcha)=)([^&]*)/gi, (_m, p, _v, val) => `${p}<${String(val).length} chars>`);

function resumoHeaders(h: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    const nome = k.toLowerCase();
    if (nome === "authorization") out[k] = `<presente, ${v.length} chars>`;
    else if (nome === "cookie") out[k] = `<presente, ${v.length} chars>`;
    else out[k] = v;
  }
  return out;
}

ws.on("message", (raw) => {
  const msg = JSON.parse(String(raw)) as {
    method?: string;
    params?: any;
  };
  if (msg.method === "Network.requestWillBeSent") {
    const req = msg.params.request as { url: string; method: string; headers: Record<string, string> };
    if (!/transito-api/.test(req.url)) return;
    pedidos.set(msg.params.requestId, req);
    console.log(`\n>>> ${req.method} ${redigirUrl(req.url)}`);
    console.log("    headers:", JSON.stringify(resumoHeaders(req.headers)));
  } else if (msg.method === "Network.responseReceived") {
    const p = pedidos.get(msg.params.requestId);
    if (!p) return;
    console.log(`<<< ${msg.params.response.status} ${redigirUrl(p.url)}`);
  } else if (msg.method === "Network.loadingFinished") {
    const p = pedidos.get(msg.params.requestId);
    if (!p) return;
    const id = seq + 1;
    send("Network.getResponseBody", { requestId: msg.params.requestId });
    pendentesCorpo.set(id, p.url);
  } else if (msg.method === undefined) {
    // respostas de comandos (getResponseBody)
    const resp = (msg as any);
    if (resp.id && pendentesCorpo.has(resp.id)) {
      const url = pendentesCorpo.get(resp.id)!;
      pendentesCorpo.delete(resp.id);
      const corpo = String(resp.result?.body ?? "").slice(0, 400);
      console.log(`    corpo: ${corpo.replace(/"(ticket|token|t)":"[^"]+"/g, '"$1":"<redigido>"')}`);
    }
  }
});

const pendentesCorpo = new Map<number, string>();

setTimeout(() => {
  console.log("\nFim da captura.");
  ws.close();
  process.exit(0);
}, segundos * 1000);
