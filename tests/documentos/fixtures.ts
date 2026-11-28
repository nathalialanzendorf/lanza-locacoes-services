/**
 * Geradores de arquivos de teste (PDF e JPEG) a partir de linhas de texto.
 *
 * Os documentos usados nos testes são fictícios (nenhum dado real de cliente).
 * Cada documento é gerado em três formatos:
 *  - PDF com camada de texto (leitura direta, sem OCR);
 *  - JPEG (leitura por OCR);
 *  - PDF escaneado, com o JPEG embutido (OCR sobre a imagem do PDF, como a CNH-e do gov.br).
 */
import sharp from "sharp";

const PAGINA_LARGURA = 595;
const PAGINA_ALTURA = 842;

function escaparTextoPdf(texto: string): string {
  return texto.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/**
 * Comentário de preenchimento no cabeçalho do PDF. O código de leitura decodifica o base64 com
 * `Buffer.from`, que usa o pool interno do Node para buffers < 4 KB, e o pdf.js do `pdf-parse`
 * ignora o `byteOffset` desses buffers. PDFs reais têm dezenas de KB; os de teste precisam passar de 4 KB.
 */
const PREENCHIMENTO = `%${"-".repeat(5000)}\n`;

/** Monta um PDF a partir de objetos já serializados (calcula xref e trailer). */
function montarPdf(objetos: Buffer[]): Buffer {
  const partes: Buffer[] = [Buffer.from(`%PDF-1.4\n%\xe2\xe3\xcf\xd3\n${PREENCHIMENTO}`, "latin1")];
  const offsets: number[] = [];
  let pos = partes[0]!.length;

  objetos.forEach((corpo, i) => {
    offsets.push(pos);
    const bloco = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
      corpo,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    partes.push(bloco);
    pos += bloco.length;
  });

  const xrefPos = pos;
  let xref = `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  partes.push(Buffer.from(xref, "latin1"));

  // `Buffer.alloc` nunca usa o pool interno do Node. O pdf.js do `pdf-parse` ignora o
  // `byteOffset` do Buffer e leria bytes errados de um PDF pequeno vindo do pool.
  const total = partes.reduce((soma, p) => soma + p.length, 0);
  const saida = Buffer.alloc(total);
  let desloc = 0;
  for (const p of partes) {
    p.copy(saida, desloc);
    desloc += p.length;
  }
  return saida;
}

/** PDF de uma página com texto selecionável (uma linha de texto por linha informada). */
export function gerarPdfTexto(linhas: string[]): Buffer {
  const tamanhoFonte = 11;
  const entrelinha = 18;
  const margemTopo = 60;
  const comandos = ["BT", `/F1 ${tamanhoFonte} Tf`];
  linhas.forEach((linha, i) => {
    const y = PAGINA_ALTURA - margemTopo - i * entrelinha;
    if (y < 40) throw new Error("Texto não cabe em uma página do PDF de teste.");
    if (!linha.trim()) return;
    comandos.push(`1 0 0 1 50 ${y} Tm`, `(${escaparTextoPdf(linha)}) Tj`);
  });
  comandos.push("ET");
  const conteudo = Buffer.from(comandos.join("\n"), "latin1");

  return montarPdf([
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "latin1"),
    Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGINA_LARGURA} ${PAGINA_ALTURA}] ` +
        "/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
      "latin1",
    ),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", "latin1"),
    Buffer.concat([
      Buffer.from(`<< /Length ${conteudo.length} >>\nstream\n`, "latin1"),
      conteudo,
      Buffer.from("\nendstream", "latin1"),
    ]),
  ]);
}

function escaparXml(texto: string): string {
  return texto.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** JPEG com as linhas escritas em preto sobre fundo branco (como uma foto/scan nítido do documento). */
export async function gerarJpegTexto(linhas: string[]): Promise<Buffer> {
  const tamanhoFonte = 40;
  const entrelinha = 66;
  const margem = 50;
  const largura = 1500;
  const altura = margem * 2 + linhas.length * entrelinha;

  const textos = linhas
    .map((linha, i) =>
      linha.trim()
        ? `<text x="${margem}" y="${margem + (i + 1) * entrelinha - 18}" font-family="Arial, Helvetica, sans-serif" ` +
          `font-size="${tamanhoFonte}" fill="#000">${escaparXml(linha)}</text>`
        : "",
    )
    .join("");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${largura}" height="${altura}">` +
    `<rect width="100%" height="100%" fill="#fff"/>${textos}</svg>`;

  return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
}

/** PDF escaneado: sem camada de texto, só a imagem JPEG da página (CNH-e, fatura digitalizada). */
export async function gerarPdfComJpeg(jpeg: Buffer): Promise<Buffer> {
  const meta = await sharp(jpeg).metadata();
  const w = meta.width ?? 1500;
  const h = meta.height ?? 1000;
  const escala = Math.min((PAGINA_LARGURA - 40) / w, (PAGINA_ALTURA - 40) / h);
  const larguraPdf = (w * escala).toFixed(2);
  const alturaPdf = (h * escala).toFixed(2);
  const conteudo = Buffer.from(`q ${larguraPdf} 0 0 ${alturaPdf} 20 ${PAGINA_ALTURA - 20 - h * escala} cm /Im1 Do Q`, "latin1");

  return montarPdf([
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "latin1"),
    Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGINA_LARGURA} ${PAGINA_ALTURA}] ` +
        "/Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>",
      "latin1",
    ),
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB ` +
          `/BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
        "latin1",
      ),
      jpeg,
      Buffer.from("\nendstream", "latin1"),
    ]),
    Buffer.concat([
      Buffer.from(`<< /Length ${conteudo.length} >>\nstream\n`, "latin1"),
      conteudo,
      Buffer.from("\nendstream", "latin1"),
    ]),
  ]);
}
