# Casa Nostra Barbearia — Sistema de agendamento

Sistema web da **Casa Nostra Barbearia**: agendamento online para o cliente e painel de gestão para a barbearia. Site estático, sem servidor — o banco de dados fica no navegador (IndexedDB), com o localStorage como espelho e cópia de segurança, para não perder os dados.

São **dois sistemas** no mesmo projeto, com o mesmo banco de dados local:

- **Cliente** (`index.html`, link principal): só agendamento. É o link que vai para os clientes.
- **Barbearia** (`painel/index.html`, link principal + `/painel`): só o painel e as configurações. É o link da barbearia — não passa para os clientes. Funciona na web (navegador do computador) e como **aplicativo instalado no celular** (ícone na tela inicial, abre em tela cheia; ver `manifest.json` e `sw.js`).

Inspirado no site de referência enviado pelo Jefferson: https://starlit-choux-f4bd3a.netlify.app (originalmente "Barbearia Carli | Agende seu horário").

## O que o sistema faz (MVP — itens 1 e 2)

### 1. Agendamento (cliente)
- Escolhe o serviço: **Corte R$ 40**, **Barba R$ 35**, **Corte e barba R$ 70**, **Sobrancelha R$ 15**, **Luzes R$ 100**, **Hidratação R$ 40**, **Pigmentação R$ 25** ou **Progressiva masculina R$ 100**.
- Escolhe o barbeiro (ou "Qualquer barbeiro", que usa o primeiro livre) num **carrossel horizontal** com a foto grande de cada barbeiro (setas ‹ › no computador, arraste/toque no celular; funciona também com o teclado).
- Escolhe o dia e o horário. Horários já ocupados aparecem riscados e não podem ser selecionados — não dá para agendar dois clientes no mesmo horário com o mesmo barbeiro.
- Informa nome e WhatsApp e reserva. Aparece a confirmação **"Horário reservado!"** com o resumo e o botão **"Enviar confirmação pelo WhatsApp"**, que abre o WhatsApp da barbearia com a mensagem pronta.

### 2. Painel da barbearia
- Agenda do dia, próximo cliente e previsão do dia em R$.
- Por agendamento: **Confirmar, Concluir, Falta, Cancelar e Remarcar**.
- Busca por nome ou telefone do cliente.
- **Agendamento manual**: a barbearia cria um horário direto no painel.
- **Histórico**: atendimentos concluídos, faltas e cancelamentos mais recentes.

### Configurações
- Número de WhatsApp da barbearia (usado no botão de confirmação).
- Barbeiros: adicionar, renomear, ativar/desativar e excluir.
  - **Foto do barbeiro**: em Configurações → Barbeiros, toque em **Foto** e escolha uma imagem do aparelho. A foto é cortada em quadrado, reduzida para no máximo 256px e salva na hora (não precisa clicar em "Salvar configurações"); ela aparece redonda na escolha do barbeiro (passo 2) e no painel. **Remover foto** volta a mostrar as iniciais. Sem foto, o barbeiro continua com as iniciais do nome.
- Serviços e preços: nome, preço e duração de cada serviço.
- Horário de funcionamento: abertura, fechamento e duração do intervalo.
- Dias fechados da semana e datas fechadas específicas.
- Exportar os dados em JSON, importar um backup e apagar todos os dados.

## Banco de dados local (IndexedDB)

Não há servidor: os dados (agendamentos, barbeiros e fotos, serviços, preços, horários e WhatsApp) ficam guardados no navegador, no banco **IndexedDB** (`casa-nostra-barbearia`, store `kv`, chave `state`).

- **Toda gravação é dupla**: escreve no IndexedDB e mantém o localStorage atualizado como espelho (`barbearia-carli-v1`), além de uma cópia de segurança (`barbearia-carli-v1-backup`).
- **Migração automática**: na primeira abertura com o banco, os dados antigos do localStorage são copiados para o IndexedDB sem apagar nada; se o dado principal estiver corrompido, o app restaura da cópia de segurança.
- **Importar backup**: em Configurações → Dados, **Importar backup** lê um arquivo JSON exportado antes e restaura tudo (com confirmação). **Apagar todos os dados** limpa o IndexedDB, o localStorage e a cópia.
- Se o navegador não tiver IndexedDB, o app funciona só com o localStorage, como antes — nada se perde.

## Como rodar localmente

Não precisa instalar nada. Basta abrir o arquivo `index.html` no navegador (duplo clique) ou servir a pasta com um servidor simples:

```bash
# com Python
python3 -m http.server 8000
# depois abra http://localhost:8000

# ou com Node
npx serve .
```

Os agendamentos de exemplo (Carlos, Rafael e João Pedro, no dia de hoje) aparecem no painel na primeira abertura, para demonstrar a agenda. Para apagar tudo, use **Configurações → Apagar todos os dados**.

## Estrutura

| Arquivo | O que é |
| --- | --- |
| `index.html` | Sistema do cliente: só o agendamento (sem painel e sem configurações) |
| `painel/index.html` | Sistema da barbearia: só o painel e as configurações (sem agendamento); instalável como aplicativo no celular |
| `manifest.json` | Manifesto do aplicativo do painel (nome, ícones e tela inicial em `/painel/`) |
| `sw.js` | Service worker do painel: deixa abrir sem internet e permite instalar como aplicativo (busca sempre a versão nova primeiro) |
| `styles.css` | Visual da barbearia (tema escuro) |
| `app.js` | Toda a lógica: agenda, conflitos de horário, painel e configurações (o mesmo arquivo roda nas duas páginas) |
| `logo.jpg` | Logo da barbearia (imagem enviada pelo Jefferson) |
| `logo-crop.jpg` | Logo recortada ao emblema, usada no cabeçalho e na seção "A casa" (só a logo, sem nome escrito) |
| `logo-hero.jpg` | Logo do hero com os pretos zerados, para sumir sobre a foto de fundo (blend screen) |
| `hero-bg.jpg` | Foto de fundo do hero: interior de barbearia premium (foto de https://www.perfectfade.co.uk/, arquivo `assets/hero-interior-B7p7EyYx.jpg`) |
| `README.md` | Este arquivo |

> Nota: a logo e a foto de fundo também estão embutidas em `styles.css` (variáveis `--logo-img`, `--logo-img-crop`, `--logo-img-hero` e `--hero-bg`) e o favicon em `index.html`, porque o conector do GitHub não envia arquivos binários — `logo.jpg`, `logo-crop.jpg`, `logo-hero.jpg` e `hero-bg.jpg` ficam no projeto local e podem ser enviados ao repositório depois com `git push`.

## Publicar online

O projeto é um site estático, então pode ser publicado no Cloudflare Pages (ou Netlify/Vercel) apontando para este repositório no GitHub. No Cloudflare Pages: **Workers & Pages → Create → Pages → Connect to Git** → escolha o repositório `emjeff20/barbearia-carli` → framework "None" (site estático, sem build) → Deploy.
