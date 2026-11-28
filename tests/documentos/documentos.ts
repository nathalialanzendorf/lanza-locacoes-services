/**
 * Documentos fictícios usados nos testes de leitura (CNH, CRLV e comprovante de residência).
 * Nenhum dado é real: nomes, CPF (dígitos verificadores válidos de CPF de teste), placa e chassi são inventados.
 *
 * `linhas` é o conteúdo escrito no PDF e no JPEG; `esperado` são todos os campos que a leitura deve devolver.
 */

export const CNH = {
  linhas: [
    "CARTEIRA NACIONAL DE HABILITAÇÃO",
    "Nome completo: JOAO CARLOS PEREIRA DOS SANTOS",
    "CPF: 529.982.247-25",
    "Data de nascimento: 15/05/1985",
    "Doc. identidade: 4123456 SSP/SC",
    "Nº Registro: 04283957610",
    "Categoria: B",
    "1ª Habilitação: 12/03/2008",
    "Data de emissão: 10/01/2024",
    "Validade: 12/03/2029",
    "FILIAÇÃO",
    "ANTONIO PEREIRA DOS SANTOS",
    "MARIA APARECIDA DOS SANTOS",
  ],
  esperado: {
    nome: "JOAO CARLOS PEREIRA DOS SANTOS",
    cpf: "529.982.247-25",
    dataNascimento: "15/05/1985",
    rg: "4123456 SSP/SC",
    cnh: {
      numeroRegistro: "04283957610",
      categoria: "B",
      primeiraHabilitacao: "12/03/2008",
      dataEmissao: "10/01/2024",
      validade: "12/03/2029",
    },
    filiacao: "ANTONIO PEREIRA DOS SANTOS / MARIA APARECIDA DOS SANTOS",
  },
};

export const CRLV = {
  linhas: [
    "CERTIFICADO DE REGISTRO E LICENCIAMENTO DE VEÍCULO",
    "EXERCÍCIO 2026",
    "PLACA",
    "CHASSI",
    "RENAVAM",
    "MARCA / MODELO",
    "ANO FABRICAÇÃO / ANO MODELO",
    "COR PREDOMINANTE",
    "NOME DO PROPRIETÁRIO",
    "UF",
    "RAB2C34",
    "9BGKS48Y0DG123456",
    "01234567890",
    "FORD/FIESTA SEDAN 1.6 GNV",
    "2012/2013",
    "PRATA",
    "LOCADORA EXEMPLO LTDA",
    "SC",
  ],
  esperado: {
    placa: "RAB-2C34",
    chassi: "9BGKS48Y0DG123456",
    renavam: "01234567890",
    marcaModelo: "FORD/FIESTA SEDAN 1.6 GNV",
    anoModelo: "2012/2013",
    cor: "PRATA",
    ufRegistro: "SC",
    proprietarioNome: "LOCADORA EXEMPLO LTDA",
  },
};

export const COMPROVANTE = {
  linhas: [
    "CELESC DISTRIBUIÇÃO S.A.",
    "CONTA DE ENERGIA ELÉTRICA",
    "Cliente: JOAO CARLOS PEREIRA DOS SANTOS",
    "RUA DAS FLORES, 123 APTO 45",
    "CENTRO",
    "88010-400 - FLORIANOPOLIS - SC",
    "Telefone: (48) 99999-1234",
    "E-mail: joao.pereira@exemplo.com.br",
  ],
  esperado: {
    titular: "JOAO CARLOS PEREIRA DOS SANTOS",
    endereco: {
      cep: "88010-400",
      logradouro: "RUA DAS FLORES",
      numero: "123",
      complemento: "APTO 45",
      bairro: "CENTRO",
      cidade: "FLORIANOPOLIS",
      uf: "SC",
    },
    telefone: "(48) 99999-1234",
    email: "joao.pereira@exemplo.com.br",
  },
};
