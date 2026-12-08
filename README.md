# Anillos Guillén website

*Automatically synced with your [v0.app](https://v0.app) deployments*

[![Deployed on Vercel](https://img.shields.io/badge/Deployed%20on-Vercel-black?style=for-the-badge&logo=vercel)](https://vercel.com/ramon-guillens-projects/v0-anillos-guillen-website)
[![Built with v0](https://img.shields.io/badge/Built%20with-v0.app-black?style=for-the-badge)](https://v0.app/chat/rV1U7Azmy3Z)

## Overview

This repository will stay in sync with your deployed chats on [v0.app](https://v0.app).
Any changes you make to your deployed app will be automatically pushed to this repository from [v0.app](https://v0.app).

## Deployment

Your project is live at:

**[https://vercel.com/ramon-guillens-projects/v0-anillos-guillen-website](https://vercel.com/ramon-guillens-projects/v0-anillos-guillen-website)**

## Build your app

Continue building your app on:

**[https://v0.app/chat/rV1U7Azmy3Z](https://v0.app/chat/rV1U7Azmy3Z)**

## How It Works

1. Create and modify your project using [v0.app](https://v0.app)
2. Deploy your chats from the v0 interface
3. Changes are automatically pushed to this repository
4. Vercel deploys the latest version from this repository
# Bot privado de catálogo por WhatsApp

El asistente permite actualizar, agregar u ocultar anillos. Puede cambiar precio,
foto, color de oro de 14K y puntos del diamante central. Acepta frases
como «actualizar el precio del anillo 2422 a 10,000» y «cambiar la foto del
anillo 0422». Escribe «menú» para usar los botones. Los borradores vencen a los
30 minutos de su último paso. Solo se escribe en el catálogo al confirmar.

1. Aplica `scripts/009_whatsapp_catalog.sql` en el editor SQL de Supabase
   si todavía no lo ejecutaste. Luego aplica `scripts/010_whatsapp_catalog_update_fields.sql`
   y `scripts/011_whatsapp_catalog_add_hide.sql`, en ese orden y solo si faltan.
   Usa un proyecto de prueba para verificar el flujo antes de habilitarlo
   en producción.
2. Configura estas variables en el servidor, además de las variables de
   Supabase existentes:

   - `WHATSAPP_PHONE_NUMBER_ID`: ID del número en Meta, no el número de teléfono.
   - `WHATSAPP_GRAPH_VERSION`: versión habilitada en tu aplicación Meta (formato `vNN.0`).
   - `WHATSAPP_ACCESS_TOKEN`: token autorizado para enviar mensajes y leer medios.
   - `WHATSAPP_APP_SECRET`: secreto de la aplicación Meta para verificar firmas.
   - `WHATSAPP_VERIFY_TOKEN`: secreto aleatorio que eliges para verificar el webhook.
   - `WHATSAPP_ALLOWED_SENDERS`: IDs de WhatsApp autorizados separados por comas.
     Para números, usa el identificador exacto que entrega Meta, sin `+`.
     También se aceptan IDs de usuario de WhatsApp específicos de la empresa.

3. En la aplicación Meta, configura el webhook HTTPS
   `https://<tu-dominio>/api/whatsapp/catalog` con el mismo token de
   verificación y suscribe el campo `messages`.
4. Desde un remitente autorizado, escribe «menú». Prueba cancelar, confirmar
   y pulsar de nuevo una confirmación anterior. Repite con una foto JPEG o
   PNG y comprueba la ficha pública. Con un anillo de prueba, comprueba que
   **Agregar anillo** lo publica y **Quitar del catálogo** lo oculta. Reactívalo
   desde el admin. Verifica también que un remitente fuera
   de la lista no pueda iniciar el flujo.

Meta documenta la [estructura de los eventos del webhook](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages).
