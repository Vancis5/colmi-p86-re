/** Gated Web Bluetooth 0x74 watch-face uploader for Colmi P86 (0xFEEA only). */
import { crc16Moyoung } from './rle.ts';
import { simulateWatch } from './verifier.ts';

const SVC_FEEA = 0xfeea;
const FEE2 = '0000fee2-0000-1000-8000-00805f9b34fb';
const FEE3 = '0000fee3-0000-1000-8000-00805f9b34fb';
const FEE6 = '0000fee6-0000-1000-8000-00805f9b34fb';

const CMD = 0x74;
const CHUNK = 10_240;
const PACKET = 244;
const DELAY_MS = 18;
const TIMEOUT_MS = 10_000;

const HEAD = [0xfe, 0xea, 0x20];

function cmdFrame(cmd: number, ...payload: number[]): Uint8Array {
  return new Uint8Array([...HEAD, payload.length + 5, cmd, ...payload]);
}

function dataFrame(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out.set(HEAD, 0);
  out[3] = payload.length + 5;
  out[4] = CMD;
  out.set(payload, 5);
  return out;
}

const QUERY = cmdFrame(0xba, 0x01);
const QUERY_REPLY = new Uint8Array([0xfe, 0xea, 0x20, 0x08, 0xba, 0x01, 0x00, 0x28]);
const AFTER = [
  cmdFrame(0xb4, 0x11, 0x63, 0x82, 0x00, 0x00),
  cmdFrame(0x19, 0x07),
  cmdFrame(0xfa),
  cmdFrame(0x29),
];
const ACTIVE_REPLY = new Uint8Array([0xfe, 0xea, 0x20, 0x06, 0x29, 0x07]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const hex = (a: Uint8Array) => Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('-');

export interface FlashCallbacks {
  onLog: (msg: string) => void;
  onProgress: (pct: number) => void;
}

export async function flashFaceBle(data: Uint8Array, cb: FlashCallbacks): Promise<void> {
  if (!navigator.bluetooth) {
    throw new Error('Web Bluetooth not available — use Chrome or Edge over HTTPS/localhost.');
  }
  // Mandatory read-back gatekeeper before touching Bluetooth
  const report = simulateWatch(data);
  cb.onLog(`Gatekeeper PASS: ver=0x${report.ver.toString(16)} | ${report.size} B | CRC=0x${report.crc16.toString(16).toUpperCase()}`);

  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: [SVC_FEEA] }],
    optionalServices: [SVC_FEEA],
  });
  cb.onLog(`Connecting to ${device.name || device.id}...`);
  const server = await device.gatt!.connect();

  try {
    const svc = await server.getPrimaryService(SVC_FEEA);
    const fee2 = await svc.getCharacteristic(FEE2);
    const fee3 = await svc.getCharacteristic(FEE3);
    const fee6 = await svc.getCharacteristic(FEE6);

    const queue: Uint8Array[] = [];
    let waiter: ((v: Uint8Array) => void) | null = null;
    const onNotify = (ev: Event) => {
      const val = (ev.target as BluetoothRemoteGATTCharacteristic).value!;
      const bytes = new Uint8Array(val.buffer, val.byteOffset, val.byteLength).slice();
      if (waiter) {
        const fn = waiter;
        waiter = null;
        fn(bytes);
      } else {
        queue.push(bytes);
      }
    };
    const nextMsg = (): Promise<Uint8Array> => {
      if (queue.length > 0) return Promise.resolve(queue.shift()!);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => {
          waiter = null;
          reject(new Error('Timed out waiting for watch reply on FEE3'));
        }, TIMEOUT_MS);
        waiter = (v) => {
          clearTimeout(t);
          resolve(v);
        };
      });
    };

    const waitExact = async (expected: Uint8Array) => {
      while (true) {
        const msg = await nextMsg();
        if (eq(msg, expected)) return;
      }
    };

    const wait0x74 = async (): Promise<Uint8Array> => {
      while (true) {
        const msg = await nextMsg();
        if (msg.length >= 5 && msg[0] === 0xfe && msg[1] === 0xea && msg[2] === 0x20 && msg[4] === CMD) {
          if (msg[3] !== msg.length || (msg.length !== 7 && msg.length !== 9)) {
            throw new Error(`Malformed 0x74 reply: ${hex(msg)}`);
          }
          return msg.subarray(5);
        }
      }
    };

    await fee3.startNotifications();
    fee3.addEventListener('characteristicvaluechanged', onNotify);

    const wnr = (ch: BluetoothRemoteGATTCharacteristic, buf: Uint8Array) =>
      ch.writeValueWithoutResponse(new Uint8Array(buf));

    cb.onLog('Querying watch (0xBA 0x01)...');
    await wnr(fee2, QUERY);
    await waitExact(QUERY_REPLY);

    const sizeBuf = new Uint8Array(4);
    new DataView(sizeBuf.buffer).setUint32(0, data.length, false);
    await wnr(fee2, dataFrame(sizeBuf));

    const totalChunks = Math.ceil(data.length / CHUNK);
    let sentBytes = 0;
    for (let idx = 0; idx < totalChunks; idx++) {
      const req = await wait0x74();
      const expectedIdx = new Uint8Array([(idx >>> 8) & 0xff, idx & 0xff]);
      if (!eq(req, expectedIdx)) {
        throw new Error(`Expected chunk ${idx}, watch asked for ${hex(req)}`);
      }
      const chunk = data.subarray(idx * CHUNK, Math.min((idx + 1) * CHUNK, data.length));
      for (let off = 0; off < chunk.length; off += PACKET) {
        await wnr(fee6, chunk.subarray(off, Math.min(off + PACKET, chunk.length)));
        sentBytes += Math.min(PACKET, chunk.length - off);
        cb.onProgress(Math.round((sentBytes / data.length) * 100));
        await sleep(DELAY_MS);
      }
    }

    const end = await wait0x74();
    const crc = crc16Moyoung(data);
    const expectedEnd = new Uint8Array([0xff, 0xff, (crc >>> 8) & 0xff, crc & 0xff]);
    if (!eq(end, expectedEnd)) {
      throw new Error(`CRC mismatch: watch=${hex(end)} ours=${hex(expectedEnd)}`);
    }

    cb.onLog('CRC verified! Activating slot 7...');
    await wnr(fee2, dataFrame(new Uint8Array(4)));

    let settle = 1000;
    for (const pkt of AFTER) {
      await sleep(settle);
      await wnr(fee2, pkt);
      settle = 200;
    }
    await waitExact(ACTIVE_REPLY);
    cb.onProgress(100);
    cb.onLog('Done — watch confirmed slot 7 active.');
  } finally {
    if (server.connected) server.disconnect();
  }
}
