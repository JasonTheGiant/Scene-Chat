import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir } from './store'
import { protect, unprotect } from './secrets'

/**
 * Https for the devices on the network, with a certificate the app makes itself.
 *
 * A phone's browser gives a page notifications (a service worker, push) only when the page came over
 * https with a certificate the phone trusts. A certificate from a public authority is for a name on
 * the internet, which an app on a home network does not have. So each installation is its own
 * authority: on first start it makes a certificate authority (CA) of its own, and with it a
 * certificate for the addresses this PC has on the network. A phone is told once to trust that CA
 * (the file is offered at /api/ca.crt); from then on it trusts whatever certificate this installation
 * makes, also after the PC's address has changed.
 *
 * Nothing here is sent anywhere, and nothing in the certificates says whose they are: the CA is
 * named "Scene Chat" with a random number, the server certificate lists addresses of the home network.
 *
 * A CA that a phone trusts could sign a certificate for any site if its key were stolen. This one
 * cannot: it carries name constraints, so a certificate it signs is valid only for addresses of a
 * private network and for "localhost". Its key is kept encrypted for the Windows user (secrets.ts).
 */

// ---------- DER, as much of it as a certificate takes ----------

const len = (n: number): number[] => (n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff])
const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag, ...len(body.length)]), body])
}
const seq = (...parts: Buffer[]): Buffer => tlv(0x30, ...parts)
const set = (...parts: Buffer[]): Buffer => tlv(0x31, ...parts)
const octets = (b: Buffer): Buffer => tlv(0x04, b)
const bits = (b: Buffer, unused = 0): Buffer => tlv(0x03, Buffer.from([unused]), b)
const bool = (v: boolean): Buffer => tlv(0x01, Buffer.from([v ? 0xff : 0]))
const utf8 = (s: string): Buffer => tlv(0x0c, Buffer.from(s, 'utf8'))
/** A whole number from its bytes: never negative, no more leading zeros than that takes. */
function int(b: Buffer): Buffer {
  let i = 0
  while (i < b.length - 1 && b[i] === 0) i++
  const body = b.subarray(i)
  return tlv(0x02, body[0] & 0x80 ? Buffer.concat([Buffer.from([0]), body]) : body)
}
function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number)
  const out = [40 * a + b]
  for (const n of rest) {
    const group = [n & 0x7f]
    for (let v = n >>> 7; v > 0; v >>>= 7) group.unshift((v & 0x7f) | 0x80)
    out.push(...group)
  }
  return tlv(0x06, Buffer.from(out))
}
/** UTCTime: good for dates up to 2049. */
const time = (d: Date): Buffer => tlv(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`, 'ascii'))
const name = (common: string): Buffer => seq(set(seq(oid('2.5.4.10'), utf8('Scene Chat'))), set(seq(oid('2.5.4.3'), utf8(common))))
const extension = (id: string, critical: boolean, value: Buffer): Buffer => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value))
const ipBytes = (ip: string): Buffer => Buffer.from(ip.split('.').map(Number))

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'))

/** The key identifier certificates point at each other with: a hash of the public key. */
function keyId(key: KeyObject): Buffer {
  const jwk = key.export({ format: 'jwk' }) as { x: string; y: string }
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
  return createHash('sha1').update(point).digest()
}

interface CertSpec {
  subject: string
  issuer: string
  /** The public key the certificate is for. */
  key: KeyObject
  /** The private key it is signed with: the CA's (for the CA itself, its own). */
  signer: KeyObject
  days: number
  extensions: Buffer[]
}

function certificate(spec: CertSpec): string {
  const serial = randomBytes(16)
  serial[0] &= 0x7f
  serial[0] |= 0x01 // a positive number of the full length
  const from = new Date(Date.now() - 24 * 3600_000) // a device whose clock is a little behind still accepts it
  const to = new Date(Date.now() + spec.days * 24 * 3600_000)
  const tbs = seq(
    tlv(0xa0, int(Buffer.from([2]))), // version 3
    int(serial),
    ECDSA_SHA256,
    name(spec.issuer),
    seq(time(from), time(to)),
    name(spec.subject),
    spec.key.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(...spec.extensions))
  )
  const der = seq(tbs, ECDSA_SHA256, bits(sign('sha256', tbs, spec.signer)))
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').trimEnd()}\n-----END CERTIFICATE-----\n`
}

/** The networks a certificate of this CA may be for: the private ones, this machine itself, and link-local. */
const PRIVATE_NETS: [string, string][] = [
  ['10.0.0.0', '255.0.0.0'],
  ['172.16.0.0', '255.240.0.0'],
  ['192.168.0.0', '255.255.0.0'],
  ['100.64.0.0', '255.192.0.0'],
  ['169.254.0.0', '255.255.0.0'],
  ['127.0.0.0', '255.0.0.0']
]
export const isPrivateIp = (ip: string): boolean => {
  const b = ipBytes(ip)
  return b.length === 4 && PRIVATE_NETS.some(([net, mask]) => ipBytes(net).every((n, i) => (b[i] & ipBytes(mask)[i]) === n))
}

/** A new CA: a key, and the certificate it signs for itself. The number in its name tells two installations apart in a phone's list. */
function makeCa(): { key: KeyObject; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const subject = `Scene Chat local CA ${randomBytes(3).toString('hex')}`
  const cert = certificate({
    subject,
    issuer: subject,
    key: publicKey,
    signer: privateKey,
    days: 3650,
    extensions: [
      extension('2.5.29.19', true, seq(bool(true), int(Buffer.from([0])))), // a CA, and none below it
      extension('2.5.29.15', true, bits(Buffer.from([0x06]), 1)), // signs certificates (and revocation lists)
      extension('2.5.29.14', false, octets(keyId(publicKey))),
      // only for the home network: private addresses and "localhost", nothing on the internet
      extension('2.5.29.30', true, seq(tlv(0xa0, seq(tlv(0x82, Buffer.from('localhost', 'ascii'))), ...PRIVATE_NETS.map(([net, mask]) => seq(tlv(0x87, ipBytes(net), ipBytes(mask)))))))
    ]
  })
  return { key: privateKey, cert }
}

/** A server certificate of the CA for "localhost" and the addresses given (exported for the test of what the CA may not sign). */
export function issue(ca: { key: KeyObject; cert: string }, ips: string[], dns: string[] = ['localhost']): { key: KeyObject; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const caCert = new X509Certificate(ca.cert)
  const caSubject = /CN=(.+)$/m.exec(caCert.subject)?.[1] ?? ''
  const cert = certificate({
    subject: 'Scene Chat',
    issuer: caSubject,
    key: publicKey,
    signer: ca.key,
    days: 365,
    extensions: [
      extension('2.5.29.19', true, seq()),
      extension('2.5.29.15', true, bits(Buffer.from([0x80]), 7)), // signs the handshake
      extension('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))), // a server's certificate
      extension('2.5.29.17', false, seq(...dns.map((d) => tlv(0x82, Buffer.from(d, 'ascii'))), ...ips.map((ip) => tlv(0x87, ipBytes(ip))))),
      extension('2.5.29.14', false, octets(keyId(publicKey))),
      extension('2.5.29.35', false, seq(tlv(0x80, keyId(caCert.publicKey))))
    ]
  })
  return { key: privateKey, cert }
}

// ---------- kept on disk ----------

const dir = (): string => join(dataDir(), 'tls')
const read = (file: string): Promise<string | undefined> => readFile(join(dir(), file), 'utf8').catch(() => undefined)
const pem = (key: KeyObject): string => key.export({ type: 'pkcs8', format: 'pem' }) as string

export interface Tls {
  /** The server's key and certificate, for the https listener. */
  key: string
  cert: string
  /** The CA certificate a device is told to trust: PEM, and as the bytes offered for download. */
  ca: string
  caDer: Buffer
  /** A short name for the CA, as a phone lists it. */
  caName: string
  /** Its SHA-256 fingerprint, to compare with what the phone shows before trusting it. */
  fingerprint: string
}

async function loadCa(): Promise<{ key: KeyObject; cert: string }> {
  const [cert, stored] = await Promise.all([read('ca.crt'), read('ca.key')])
  if (cert && stored) {
    try {
      const plain = await unprotect(stored)
      if (plain) {
        const key = createPrivateKey(plain)
        // the pair belongs together, and the CA has years left
        const x = new X509Certificate(cert)
        if (x.checkPrivateKey(key) && Date.parse(x.validTo) - Date.now() > 400 * 24 * 3600_000) return { key, cert }
      }
    } catch {
      /* unreadable: a new one below (devices have to trust it again) */
    }
  }
  const ca = makeCa()
  await mkdir(dir(), { recursive: true })
  await writeFile(join(dir(), 'ca.crt'), ca.cert)
  await writeFile(join(dir(), 'ca.key'), await protect(pem(ca.key)))
  return ca
}

/**
 * The certificates for the https listener: the CA of this installation (made on first use) and a
 * server certificate for the addresses given. The server certificate is made again when the PC has
 * an address it does not list, or when it has less than a month left; the CA stays, so a phone that
 * trusts it has nothing to do again.
 */
export async function ensure(addresses: string[]): Promise<Tls> {
  const ips = [...new Set(['127.0.0.1', ...addresses])].filter(isPrivateIp)
  const ca = await loadCa()
  const caX = new X509Certificate(ca.cert)
  let key = await read('server.key')
  let cert = await read('server.crt')
  let good = false
  if (key && cert) {
    try {
      const x = new X509Certificate(cert)
      good = x.verify(caX.publicKey) && x.checkPrivateKey(createPrivateKey(key)) && Date.parse(x.validTo) - Date.now() > 30 * 24 * 3600_000 && ips.every((ip) => x.checkIP(ip) !== undefined)
    } catch {
      good = false
    }
  }
  if (!good || !key || !cert) {
    const made = issue(ca, ips)
    key = pem(made.key)
    cert = made.cert
    await mkdir(dir(), { recursive: true })
    await writeFile(join(dir(), 'server.key'), key)
    await writeFile(join(dir(), 'server.crt'), cert)
  }
  return {
    key,
    cert,
    ca: ca.cert,
    caDer: caX.raw,
    caName: /CN=(.+)$/m.exec(caX.subject)?.[1] ?? 'Scene Chat local CA',
    fingerprint: caX.fingerprint256
  }
}
