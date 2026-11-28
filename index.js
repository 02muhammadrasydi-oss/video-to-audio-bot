
import express from 'express'
import makeWASocket, {
  useMultiFileAuthState,
  downloadMediaMessage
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
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    connectTimeoutMs: 60000,
    keepAliveIntervalMs: 30000,
    defaultQueryTimeoutMs: undefined
  })

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    console.log('WhatsApp connection:', connection)

    if (lastDisconnect?.error) {
      console.log('Disconnect error:', lastDisconnect.error)
    }
  })

  if (!state.creds.registered) {
    const number = process.env.WA_NUMBER

    if (!number) {
      console.log('Please set WA_NUMBER in Render')
      return
    }

    try {
      console.log('Waiting before requesting pairing code...')

      await new Promise(resolve => setTimeout(resolve, 7000))

      const code = await sock.requestPairingCode(number)

      console.log('================================')
      console.log('WHATSAPP PAIRING CODE:', code)
      console.log('================================')
    } catch (error) {
      console.error('PAIRING CODE ERROR:', error)
    }
  }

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
      console.error('VIDEO PROCESS ERROR:', error)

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
