
import express from 'express'
import makeWASocket, {
  useMultiFileAuthState
} from '@whiskeysockets/baileys'
import pino from 'pino'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { spawn } from 'child_process'
import ffmpegPath from 'ffmpeg-static'

const app = express()
const PORT = process.env.PORT || 10000

app.get('/', (req, res) => {
  res.send('Video Bot is running!')
})

app.listen(PORT, '0.0.0.0', () => {
  console.log('Server running on port ' + PORT)
})

async function startBot() {
  const { state, saveCreds } =
    await useMultiFileAuthState('./session')

  const sock = makeWASocket({
    auth: state,
    logger: pino({ level: 'info' }),
    printQRInTerminal: false,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 30000,
    syncFullHistory: false
  })

  sock.ev.on('creds.update', saveCreds)

  let pairingRequested = false

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update

    console.log('WhatsApp connection:', connection)

    if (
      !state.creds.registered &&
      !pairingRequested &&
      (connection === 'connecting' || qr)
    ) {
      pairingRequested = true

      try {
        const number = process.env.WA_NUMBER

        if (!number) {
          throw new Error('WA_NUMBER is missing')
        }

        console.log('Requesting WhatsApp pairing code...')

        const code = await sock.requestPairingCode(number)

        console.log('================================')
        console.log('WHATSAPP PAIRING CODE:', code)
        console.log('================================')
      } catch (error) {
        pairingRequested = false
        console.error('PAIRING ERROR:', error)
      }
    }

    if (connection === 'open') {
      console.log('WhatsApp connected successfully!')
    }

    if (connection === 'close') {
      console.log('WhatsApp connection closed:', lastDisconnect?.error)
    }
  })

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const msg = messages[0]

    if (!msg || !msg.message || msg.key.fromMe) return

    const video = msg.message.videoMessage
    if (!video) return

    const jid = msg.key.remoteJid

    let input
    let output

    try {
      await sock.sendMessage(jid, {
        text: '⏳ Sedang memproses video...'
      })

      const { downloadMediaMessage } =
        await import('@whiskeysockets/baileys')

      const buffer = await downloadMediaMessage(
        msg,
        'buffer',
        {},
        { logger: pino({ level: 'silent' }) }
      )

      input = path.join(os.tmpdir(), Date.now() + '.mp4')
      output = input.replace('.mp4', '-out.mp4')

      fs.writeFileSync(input, buffer)

      const ffmpeg = spawn(ffmpegPath, [
        '-y',
        '-i', input,
        '-t', '7',
        '-vf', 'scale=480:-2',
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-c:a', 'aac',
        '-b:a', '96k',
        '-movflags', '+faststart',
        output
      ])

      await new Promise((resolve, reject) => {
        ffmpeg.on('close', code => {
          if (code === 0) resolve()
          else reject(new Error('FFmpeg failed'))
        })

        ffmpeg.on('error', reject)
      })

      const result = fs.readFileSync(output)

      await sock.sendMessage(jid, {
        video: result,
        mimetype: 'video/mp4',
        caption: '✅ Video siap!'
      })

    } catch (error) {
      console.error('VIDEO ERROR:', error)

      await sock.sendMessage(jid, {
        text: 'Maaf, video gagal diproses.'
      }).catch(console.error)

    } finally {
      if (input && fs.existsSync(input)) fs.unlinkSync(input)
      if (output && fs.existsSync(output)) fs.unlinkSync(output)
    }
  })
}

startBot().catch(console.error)
