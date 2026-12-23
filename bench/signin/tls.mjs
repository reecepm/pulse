import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { generate } from 'selfsigned'

const made = await generate([{ name: 'commonName', value: 'localhost' }], {
  algorithm: 'sha256',
  extensions: [
    { name: 'basicConstraints', cA: true },
    { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] },
  ],
})

export const { cert, private: key } = made
export const certFile = fileURLToPath(new URL('../bin/signin.pem', import.meta.url))
mkdirSync(new URL('../bin/', import.meta.url), { recursive: true })
writeFileSync(certFile, cert)
