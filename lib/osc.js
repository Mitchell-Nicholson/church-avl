// Minimal OSC 1.0 encoder/decoder (messages only).

function padString(value) {
  const raw = Buffer.from(String(value), 'utf8');
  const out = Buffer.alloc(raw.length + 4 - (raw.length % 4)); // always at least one NUL
  raw.copy(out);
  return out;
}

/** args: [{type:'f'|'i'|'s', value}] */
export function encode(address, args = []) {
  const parts = [padString(address), padString(',' + args.map((a) => a.type).join(''))];
  for (const { type, value } of args) {
    if (type === 's') { parts.push(padString(value)); continue; }
    const b = Buffer.alloc(4);
    if (type === 'f') b.writeFloatBE(value);
    else if (type === 'i') b.writeInt32BE(value);
    else throw new Error(`Unsupported OSC type ${type}`);
    parts.push(b);
  }
  return Buffer.concat(parts);
}

/** Returns {address, args:[values]} or null when the packet isn't a message we understand. */
export function decode(buf) {
  let pos = 0;
  const readString = () => {
    const end = buf.indexOf(0, pos);
    if (end < 0) throw new Error('unterminated string');
    const s = buf.toString('utf8', pos, end);
    pos = end + 4 - (end % 4);
    return s;
  };
  try {
    const address = readString();
    if (!address.startsWith('/')) return null;
    if (pos >= buf.length) return { address, args: [] };
    const tags = readString();
    const args = [];
    for (const t of tags.slice(1)) {
      if (t === 'f') { args.push(buf.readFloatBE(pos)); pos += 4; }
      else if (t === 'i') { args.push(buf.readInt32BE(pos)); pos += 4; }
      else if (t === 's') args.push(readString());
      else if (t === 'b') { const n = buf.readInt32BE(pos); pos += 4; args.push(buf.subarray(pos, pos + n)); pos += Math.ceil(n / 4) * 4; }
      else return null;
    }
    return { address, args };
  } catch {
    return null;
  }
}

export const f = (value) => ({ type: 'f', value });
export const i = (value) => ({ type: 'i', value });
