# Tucuruí Online — servidor do game do Ramon

Servidor Node + WebSocket **sem dependências** (não precisa `npm install`).
É ele que sincroniza os jogadores: posição, animação, veículo/bicicleta,
aparência, nome, chat e voz (VOIP). O game continua funcionando offline
sem ele — o online só liga quando conecta aqui.

## Subir na OptikLink (grátis)

1. Crie um projeto **Node.js** na OptikLink.
2. Envie o arquivo **`tucurui-online-servidor.zip`** e extraia na raiz
   do projeto (os arquivos `server.js` e `package.json` têm que ficar
   na raiz, não dentro de outra pasta).
3. Nas variáveis de ambiente do painel, defina:
   - `ADMIN_CODE` = um código só seu (libera expulsar, dar dinheiro e
     dar veículo pelo painel ONLINE do jogo). **Não compartilhe.**
   - `PORT` = só se o painel pedir; normalmente ele já define sozinho.
   - `MAX_PLAYERS` = opcional (padrão 16 por sala).
4. Aperte **Start** (o painel roda `npm start`, que é `node server.js`).
5. Copie o endereço que o painel mostrar (ex.:
   `seu-projeto.optiklink.com` ou o link com `https://`).

## Testar com um amigo

1. Você e seu amigo abrem o jogo pelo link de sempre.
2. Cada um toca no botão **ONLINE**, cola o endereço do servidor,
   escreve o nome e toca em **Conectar** (sala `tucurui` pros dois).
3. Vocês já se veem na cidade: andando, correndo, dirigindo e
   pedalando, com nome flutuando e pontinho verde no minimapa.
4. Chat no painel ONLINE; voz segurando o botão **VOIP**
   (o celular vai pedir permissão do microfone na primeira vez).

Atalho: dá pra mandar o link do jogo já com o servidor dentro, aí ele
conecta sozinho ao abrir: acrescente no fim do link
`?servidor=seu-projeto.optiklink.com&nome=Amigo`

Sala privada: os dois colocam o mesmo nome de sala no painel
(ex.: `ramon-e-amigo`) e só vocês entram nela.

## Admin (só o dono)

No painel ONLINE, digite o `ADMIN_CODE` que você definiu no servidor e
toque em **Liberar**. Aí cada jogador da lista ganha os botões
**R$ 1.000**, **Carro** e **Expulsar**. O código é conferido no
servidor — ele não fica escondido no jogo.

## Rodar no computador (teste)

```
node server.js        # sobe na porta 3000
node test.js          # teste automático com 2 jogadores
```

No jogo, endereço `localhost:3000` conecta no servidor local.

## Opção tudo-em-um (jogo + servidor no mesmo link)

Se quiser que o próprio servidor entregue o jogo: copie o `index.html`
e a pasta `assets/` do jogo para dentro de `public/` antes de zipar.
Aí quem abrir o endereço da OptikLink já cai no jogo conectado.
Sem isso, o servidor responde uma página simples em `/` e o jogo
segue pelo link de sempre (recomendado: o ZIP fica leve e o jogo
atualiza sem precisar subir de novo).

## Conferir se está no ar

Abra `https://seu-projeto.optiklink.com/health` — deve responder
`{"ok":true,...}` com o número de jogadores online.

## Plano futuro (anotado pelo Ramon, ainda não é agora)

- Empregos no game
- Mais carros na concessionária
- Loja pra comprar celular (a pessoa entra sem celular e compra)
- Conta e progresso salvos no servidor
