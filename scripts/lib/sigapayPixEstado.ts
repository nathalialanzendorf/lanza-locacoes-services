/**
 * Estado compartilhado entre os dois passos do SigaPay PIX:
 *   1) sigapayPixSolicitarCodigo.ts — grava id, telefone e placa
 *   2) sigapayPixVerificarCodigo.ts — lê o id, grava token e cookies
 *
 * O ficheiro contém credenciais depois do passo 2 (token, cookies).
 * Padrão: %TEMP%\sigapay_pix_estado.json. Mude com SIGAPAY_PIX_ESTADO.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const ESTADO_FILE =
  process.env.SIGAPAY_PIX_ESTADO?.trim() || path.join(os.tmpdir(), "sigapay_pix_estado.json");

export type EstadoPix = {
  phone: string;
  placa: string;
  id: string;
  createdAt: string;
  verificadoEm?: string;
  /** Sensível. */
  token?: string;
  /** Nomes dos campos onde o token foi encontrado (não sensível). */
  tokenChaves?: string[];
  /** Sensível: cada item é um Set-Cookie completo. */
  setCookie?: string[];
  /** Sensível. */
  authorization?: string;
};

export function lerEstado(): EstadoPix {
  if (!fs.existsSync(ESTADO_FILE)) {
    throw new Error(
      `Estado não encontrado: ${ESTADO_FILE} — rode antes sigapayPixSolicitarCodigo.ts`,
    );
  }
  return JSON.parse(fs.readFileSync(ESTADO_FILE, "utf8")) as EstadoPix;
}

export function gravarEstado(estado: EstadoPix): void {
  fs.writeFileSync(ESTADO_FILE, JSON.stringify(estado, null, 2) + "\n", "utf8");
}
