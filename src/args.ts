// Options on the command line: --name value.
export function arg(name: string): string | undefined;
export function arg(name: string, otherwise: string): string;
export function arg(name: string, otherwise?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : otherwise;
}
