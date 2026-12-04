export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  start: number;
  end: number;
}

export function diagnostic(
  severity: Severity,
  code: string,
  message: string,
  start: number,
  end: number,
): Diagnostic {
  return { severity, code, message, start, end };
}

export function error(code: string, message: string, start: number, end: number): Diagnostic {
  return diagnostic("error", code, message, start, end);
}

export function warning(code: string, message: string, start: number, end: number): Diagnostic {
  return diagnostic("warning", code, message, start, end);
}

export function info(code: string, message: string, start: number, end: number): Diagnostic {
  return diagnostic("info", code, message, start, end);
}
