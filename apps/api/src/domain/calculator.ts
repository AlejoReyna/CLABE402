/**
 * Safe arithmetic evaluator: a hand-written recursive-descent parser (no eval/Function).
 * Supports + - * / % ^ (right-associative), parentheses, decimals and a fixed function set.
 */

export const CALCULATE_MAX_LENGTH = 200;

type Token =
  | { type: "number"; value: number }
  | { type: "name"; value: string }
  | { type: "op"; value: string };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      const match = /^\d+(?:\.\d*)?|^\.\d+/.exec(input.slice(i));
      if (!match) throw new Error(`Número inválido cerca de "${input.slice(i, i + 8)}".`);
      tokens.push({ type: "number", value: Number(match[0]) });
      i += match[0].length;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const match = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(input.slice(i))!;
      tokens.push({ type: "name", value: match[0].toLowerCase() });
      i += match[0].length;
      continue;
    }
    if ("+-*/%^(),".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    throw new Error(`Carácter no soportado: "${ch}".`);
  }
  return tokens;
}

const FUNCTIONS: Record<string, (args: number[]) => number> = {
  sqrt: (a) => { requireArity("sqrt", a, 1); if (a[0]! < 0) throw new Error("sqrt de un número negativo."); return Math.sqrt(a[0]!); },
  abs: (a) => { requireArity("abs", a, 1); return Math.abs(a[0]!); },
  round: (a) => { requireArity("round", a, 1); return Math.round(a[0]!); },
  floor: (a) => { requireArity("floor", a, 1); return Math.floor(a[0]!); },
  ceil: (a) => { requireArity("ceil", a, 1); return Math.ceil(a[0]!); },
  min: (a) => { requireAtLeast("min", a, 1); return Math.min(...a); },
  max: (a) => { requireAtLeast("max", a, 1); return Math.max(...a); },
  log: (a) => { requireArity("log", a, 1); if (a[0]! <= 0) throw new Error("log de un número no positivo."); return Math.log10(a[0]!); },
  ln: (a) => { requireArity("ln", a, 1); if (a[0]! <= 0) throw new Error("ln de un número no positivo."); return Math.log(a[0]!); },
  exp: (a) => { requireArity("exp", a, 1); return Math.exp(a[0]!); },
};

function requireArity(name: string, args: number[], expected: number) {
  if (args.length !== expected) throw new Error(`${name} espera ${expected} argumento(s) y recibió ${args.length}.`);
}
function requireAtLeast(name: string, args: number[], min: number) {
  if (args.length < min) throw new Error(`${name} espera al menos ${min} argumento(s).`);
}

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): number {
    if (!this.tokens.length) throw new Error("La expresión está vacía.");
    const value = this.parseExpr();
    if (this.pos < this.tokens.length) throw new Error("Sobran caracteres al final de la expresión.");
    return value;
  }

  private peek(): Token | undefined { return this.tokens[this.pos]; }
  private next(): Token | undefined { return this.tokens[this.pos++]; }

  private parseExpr(): number {
    let value = this.parseTerm();
    for (;;) {
      const token = this.peek();
      if (token?.type === "op" && (token.value === "+" || token.value === "-")) {
        this.next();
        const rhs = this.parseTerm();
        value = token.value === "+" ? value + rhs : value - rhs;
      } else return value;
    }
  }

  private parseTerm(): number {
    let value = this.parseFactor();
    for (;;) {
      const token = this.peek();
      if (token?.type === "op" && (token.value === "*" || token.value === "/" || token.value === "%")) {
        this.next();
        const rhs = this.parseFactor();
        if ((token.value === "/" || token.value === "%") && rhs === 0) {
          throw new Error(token.value === "/" ? "División entre cero." : "Módulo entre cero (división entre cero).");
        }
        value = token.value === "*" ? value * rhs : token.value === "/" ? value / rhs : value % rhs;
      } else return value;
    }
  }

  private parseFactor(): number {
    const token = this.peek();
    if (token?.type === "op" && (token.value === "-" || token.value === "+")) {
      this.next();
      const value = this.parseFactor();
      return token.value === "-" ? -value : value;
    }
    return this.parsePower();
  }

  private parsePower(): number {
    const base = this.parseAtom();
    const token = this.peek();
    if (token?.type === "op" && token.value === "^") {
      this.next();
      // Right-associative: 2^3^2 = 2^(3^2). The exponent goes through parseFactor so 2^-2 works.
      return Math.pow(base, this.parseFactor());
    }
    return base;
  }

  private parseAtom(): number {
    const token = this.next();
    if (!token) throw new Error("Falta un número al final de la expresión.");
    if (token.type === "number") return token.value;
    if (token.type === "op" && token.value === "(") {
      const value = this.parseExpr();
      const close = this.next();
      if (close?.type !== "op" || close.value !== ")") throw new Error("Falta el paréntesis de cierre.");
      return value;
    }
    if (token.type === "name") {
      const fn = FUNCTIONS[token.value];
      if (!fn) throw new Error(`Función no soportada: ${token.value}.`);
      const open = this.next();
      if (open?.type !== "op" || open.value !== "(") throw new Error(`Falta "(" después de ${token.value}.`);
      const args: number[] = [];
      if (this.peek()?.type === "op" && (this.peek() as { value: string }).value === ")") {
        this.next();
      } else {
        for (;;) {
          args.push(this.parseExpr());
          const sep = this.next();
          if (sep?.type === "op" && sep.value === ",") continue;
          if (sep?.type === "op" && sep.value === ")") break;
          throw new Error(`Se esperaba "," o ")" en los argumentos de ${token.value}.`);
        }
      }
      return fn(args);
    }
    throw new Error(`Token inesperado: "${token.value}".`);
  }
}

export function calculate(expression: string): number {
  if (expression.length > CALCULATE_MAX_LENGTH) {
    throw new Error(`La expresión supera el máximo de ${CALCULATE_MAX_LENGTH} caracteres.`);
  }
  const result = new Parser(tokenize(expression)).parse();
  if (!Number.isFinite(result)) throw new Error("El resultado no es un número finito.");
  return result;
}
