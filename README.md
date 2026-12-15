```
   ⣤⠤⢴⣿⣿⣿⣯
   ⡎⠓⣺⣼⣿⣿⣿⣇      CLABE 402
   ⢣⣾⣿⣿⣿⣿⣿⣿      Inferencia IA en MXN para tus agentes de código
  ⣰⣿⣿⣿⣿⣿⣿⣿⠟
 ⣰⣿⣿⣿⣿⣿⣿⡿⠁
⠰⢿⣿⣿⣿⢿⣿⠻⣇
⣠⣿⡿⠿⠃⠐⠚⠓⠚⠒⠂
```

Modelos de pesos abiertos con saldo en pesos mexicanos. Recargas con CoDi, sin comisión, y lo usas desde el chat web o desde Codex, Claude Code, OpenCode y Grok Build. La API es compatible con OpenAI.

<table>
  <tr>
    <th align="center">Chat web</th>
    <th></th>
    <th align="center">Terminal</th>
  </tr>
  <tr>
    <td valign="middle"><img src="docs/img/chat.jpg" alt="Chat de Clabe402 en el navegador" width="460"></td>
    <td valign="middle" align="center"><b>ó</b></td>
    <td valign="middle"><img src="docs/img/cli.png" alt="Menú de la CLI de Clabe402" width="460"></td>
  </tr>
  <tr>
    <td valign="top">
      <p align="center">Abre <a href="https://www.clabe402.xyz/chat/">clabe402.xyz/chat</a></p>
<pre>curl https://www.clabe402.xyz/v1/chat/completions \
  -H "Authorization: Bearer $CLABE402_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gemma-4-26b",
       "messages":[{"role":"user","content":"Hola"}]}'</pre>
    </td>
    <td></td>
    <td valign="top">
      <p align="center">Necesitas Node.js 22 o más nuevo</p>
<pre>npx clabe402
npx clabe402 codex
npm i -g clabe402</pre>
    </td>
  </tr>
</table>

## Cómo funciona

- **Saldo:** recargas $10, $20 o $50 con CoDi (push al celular o QR). Cuando se acaba, la API responde `402` y el chat ofrece recargar.
- **Modelo:** Gemma 4 26B en una GPU de Google Cloud Run que se enciende bajo demanda; el primer mensaje puede tardar un poco.
- **Búsqueda web:** el modelo puede buscar en internet cuando el dato cambia con el tiempo; cada búsqueda se cobra aparte y se ve en tu saldo.
- **CLI:** configura la app que elijas con tu saldo, sin tocar tus archivos de configuración. Detalles en [apps/cli](apps/cli/README.md).

## Desarrollo

Requiere Node.js 22+, pnpm 10 y PostgreSQL 16. Copia `env.example` a `.env`.

```bash
pnpm install --frozen-lockfile
pnpm --filter @refillmx/shared build
pnpm --filter api migrate
pnpm dev                # http://127.0.0.1:5173
```

```bash
pnpm -r typecheck && pnpm -r build
DATABASE_URL="$TEST_DATABASE_URL" pnpm --filter api migrate
pnpm --filter api test
```

## Más

- [Desarrollo, despliegue y operación](docs/DESARROLLO.md): Lightsail, GPU, imágenes, búsqueda web, hooks de hilo terminado.
- [Guía para agentes](AGENTS.md) · [Especificación](therealmasterprompt.md) · [Material de entrega](docs/ENTREGA.md)
