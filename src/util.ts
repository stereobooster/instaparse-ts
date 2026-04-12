export class InstaparseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstaparseError";
  }
}

export function throwRuntimeException(...messages: unknown[]): never {
  throw new InstaparseError(messages.map(String).join(""));
}

export function throwIllegalArgumentException(...messages: unknown[]): never {
  throw new InstaparseError(messages.map(String).join(""));
}
