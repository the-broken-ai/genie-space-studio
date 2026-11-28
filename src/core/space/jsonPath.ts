// A small JSON scanner used to turn diagnostic paths into editor offsets without a parser
// dependency. It only needs to skip values correctly; it does not validate JSON.

export interface OffsetRange {
  start: number;
  end: number;
}

/** Splits `instructions.join_specs[0].sql` into ['instructions','join_specs',0,'sql']. */
export function parseJsonPath(path: string): Array<string | number> {
  const segments: Array<string | number> = [];
  let current = '';
  for (let i = 0; i < path.length; i++) {
    const ch = path[i];
    if (ch === '.') {
      if (current) {
        segments.push(current);
        current = '';
      }
      continue;
    }
    if (ch === '[') {
      if (current) {
        segments.push(current);
        current = '';
      }
      const close = path.indexOf(']', i);
      if (close === -1) {
        current += path.slice(i);
        break;
      }
      const inner = path.slice(i + 1, close).trim();
      if (/^\d+$/.test(inner)) {
        segments.push(Number(inner));
      } else if (inner) {
        segments.push(inner.replace(/^['"]|['"]$/g, ''));
      }
      i = close;
      continue;
    }
    current += ch;
  }
  if (current) {
    segments.push(current);
  }
  return segments;
}

class JsonScanner {
  private pos = 0;

  constructor(private readonly text: string) {}

  private skipWhitespace(): void {
    while (this.pos < this.text.length && ' \t\r\n'.includes(this.text[this.pos])) {
      this.pos++;
    }
  }

  /** Scans a string token and returns its decoded value. Assumes the cursor is at the quote. */
  private scanString(): string {
    let out = '';
    this.pos++;
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === '\\') {
        const escape = this.text[this.pos + 1];
        this.pos += 2;
        switch (escape) {
          case 'n':
            out += '\n';
            break;
          case 't':
            out += '\t';
            break;
          case 'r':
            out += '\r';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case 'u': {
            const code = Number.parseInt(this.text.slice(this.pos, this.pos + 4), 16);
            if (Number.isFinite(code)) {
              out += String.fromCharCode(code);
            }
            this.pos += 4;
            break;
          }
          case '"':
            out += '"';
            break;
          case '\\':
            out += '\\';
            break;
          default:
            out += escape ?? '';
        }
        continue;
      }
      if (ch === '"') {
        this.pos++;
        return out;
      }
      out += ch;
      this.pos++;
    }
    throw new Error('Unterminated string in JSON.');
  }

  private skipValue(): void {
    this.skipWhitespace();
    const ch = this.text[this.pos];
    if (ch === '"') {
      this.scanString();
      return;
    }
    if (ch === '{') {
      this.pos++;
      this.skipWhitespace();
      if (this.text[this.pos] === '}') {
        this.pos++;
        return;
      }
      for (;;) {
        this.skipWhitespace();
        if (this.text[this.pos] !== '"') {
          throw new Error('Expected a property name.');
        }
        this.scanString();
        this.skipWhitespace();
        if (this.text[this.pos] !== ':') {
          throw new Error('Expected a colon.');
        }
        this.pos++;
        this.skipValue();
        this.skipWhitespace();
        if (this.text[this.pos] === ',') {
          this.pos++;
          continue;
        }
        if (this.text[this.pos] === '}') {
          this.pos++;
          return;
        }
        throw new Error('Expected a comma or closing brace.');
      }
    }
    if (ch === '[') {
      this.pos++;
      this.skipWhitespace();
      if (this.text[this.pos] === ']') {
        this.pos++;
        return;
      }
      for (;;) {
        this.skipValue();
        this.skipWhitespace();
        if (this.text[this.pos] === ',') {
          this.pos++;
          continue;
        }
        if (this.text[this.pos] === ']') {
          this.pos++;
          return;
        }
        throw new Error('Expected a comma or closing bracket.');
      }
    }
    while (this.pos < this.text.length && !',]}\t\r\n '.includes(this.text[this.pos])) {
      this.pos++;
    }
  }

  locate(path: Array<string | number>): OffsetRange | undefined {
    this.skipWhitespace();
    if (path.length === 0) {
      const start = this.pos;
      this.skipValue();
      return { start, end: this.pos };
    }
    return this.locateAt(path, 0);
  }

  private locateAt(path: Array<string | number>, index: number): OffsetRange | undefined {
    this.skipWhitespace();
    const segment = path[index];
    if (typeof segment === 'number') {
      if (this.text[this.pos] !== '[') {
        return undefined;
      }
      this.pos++;
      this.skipWhitespace();
      if (this.text[this.pos] === ']') {
        return undefined;
      }
      let currentIndex = 0;
      for (;;) {
        this.skipWhitespace();
        const start = this.pos;
        if (currentIndex === segment) {
          if (index === path.length - 1) {
            this.skipValue();
            return { start, end: this.pos };
          }
          return this.locateAt(path, index + 1);
        }
        this.skipValue();
        this.skipWhitespace();
        if (this.text[this.pos] === ',') {
          this.pos++;
          currentIndex++;
          continue;
        }
        return undefined;
      }
    }
    if (this.text[this.pos] !== '{') {
      return undefined;
    }
    this.pos++;
    this.skipWhitespace();
    if (this.text[this.pos] === '}') {
      return undefined;
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.pos] !== '"') {
        return undefined;
      }
      const key = this.scanString();
      this.skipWhitespace();
      if (this.text[this.pos] !== ':') {
        return undefined;
      }
      this.pos++;
      this.skipWhitespace();
      const start = this.pos;
      if (key === segment) {
        if (index === path.length - 1) {
          this.skipValue();
          return { start, end: this.pos };
        }
        return this.locateAt(path, index + 1);
      }
      this.skipValue();
      this.skipWhitespace();
      if (this.text[this.pos] === ',') {
        this.pos++;
        continue;
      }
      return undefined;
    }
  }
}

/** Finds the offset range of the value at a diagnostic path, or undefined when it does not exist. */
export function locateJsonPath(text: string, path: string): OffsetRange | undefined {
  try {
    return new JsonScanner(text).locate(parseJsonPath(path));
  } catch {
    return undefined;
  }
}

/**
 * Finds the best range for a diagnostic: the value itself, else the closest existing parent
 * (so a missing `id` points at its object), else undefined.
 */
export function locateDiagnosticRange(text: string, path: string): OffsetRange | undefined {
  const segments = parseJsonPath(path);
  for (let length = segments.length; length >= 0; length--) {
    const range = locateJsonPath(text, segmentsToPath(segments.slice(0, length)));
    if (range) {
      return range;
    }
  }
  return undefined;
}

function segmentsToPath(segments: Array<string | number>): string {
  return segments
    .map((segment, index) =>
      typeof segment === 'number' ? `[${segment}]` : index === 0 ? segment : `.${segment}`,
    )
    .join('');
}
