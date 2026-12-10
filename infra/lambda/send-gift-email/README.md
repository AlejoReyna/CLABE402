# Clabe402 Gift Email Lambda (`refillmx-send-gift-email`)

AWS Lambda Event Function (On-Demand, `nodejs22.x`, `arm64`, `256 MB`, timeout `10 s`) que envia el correo de certificado de regalo de creditos de API usando **Amazon SES v2** (`@aws-sdk/client-sesv2`, incluido en el runtime de Lambda).

## Variables de entorno

| Variable | Requerida | Descripcion |
|---|---|---|
| `SES_FROM_EMAIL` | Si | Correo o identidad verificada en Amazon SES (`us-east-2`). |
| `APP_PUBLIC_URL` | No | URL publica de Clabe402 para el boton del correo (default `https://refillmx.app`). |

## Payload de invocacion

```json
{
  "gift_id": "gift-demo-001",
  "sender_handle": "@alexis-dev",
  "recipient_handle": "@ada-dev",
  "recipient_email": "destinatario@ejemplo.com",
  "amount_mxn": 20,
  "note": "Para que termines el PR",
  "redeem_url": "https://refillmx.app"
}
```

## Pruebas locales

```bash
npm test --prefix infra/lambda/send-gift-email
```

## Empaquetar y actualizar en AWS (`us-east-2`)

```bash
zip -j /tmp/refillmx-send-gift-email.zip infra/lambda/send-gift-email/index.mjs infra/lambda/send-gift-email/template.mjs infra/lambda/send-gift-email/package.json
aws lambda update-function-code --region us-east-2 --function-name refillmx-send-gift-email --zip-file fileb:///tmp/refillmx-send-gift-email.zip
```
