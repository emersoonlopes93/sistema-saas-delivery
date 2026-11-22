import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type DeliveryConfirmation = 'device_handoff' | 'hardware_confirmed';

export type TransportJob = {
  id: string;
  printerId: string;
  printerName: string;
  connectionType: 'tcp_raw' | 'windows_spooler' | 'simulator';
  connectionTarget: string;
  supportsBidirectionalAck: boolean;
  escposPayloadBase64: string;
  renderedText: string;
  payloadSha256: string;
};

export type TransportDeliveryResult = {
  deliveryConfirmation: DeliveryConfirmation;
  hardwareStatusNote: string;
};

export interface PrinterTransport {
  deliver(job: TransportJob, bytes: Buffer): Promise<TransportDeliveryResult>;
  detectLocalPrinters?(): Promise<string[]>;
}

const SAFE_TARGET_REGEX = /^[A-Za-z0-9._:\\/\- ()[\]]+$/;
const DLE_EOT_STATUS = Buffer.from([0x10, 0x04, 0x01]);

export class PrintTransportError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = true,
  ) {
    super(message);
    this.name = 'PrintTransportError';
  }
}

export function validateSafeTarget(target: string): string {
  const clean = target.trim();
  if (!clean || clean.length > 200 || !SAFE_TARGET_REGEX.test(clean)) {
    throw new PrintTransportError('INVALID_PRINTER_TARGET', 'Destino de impressora inválido ou bloqueado por segurança', false);
  }
  return clean;
}

export function parseTcpEndpoint(target: string): { host: string; port: number } {
  const clean = validateSafeTarget(target);
  const idx = clean.lastIndexOf(':');
  if (idx <= 0) {
    throw new PrintTransportError('INVALID_TCP_TARGET', 'Endereço TCP deve usar o formato host:porta', false);
  }
  const host = clean.slice(0, idx);
  const port = Number(clean.slice(idx + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new PrintTransportError('INVALID_TCP_PORT', 'Porta TCP inválida', false);
  }
  return { host, port };
}

export async function sendTcpEscPos(
  target: string,
  bytes: Buffer,
  supportsBidirectionalAck: boolean,
  timeoutMs = 6000,
): Promise<TransportDeliveryResult> {
  const { host, port } = parseTcpEndpoint(target);

  return new Promise<TransportDeliveryResult>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    let ackReceived: number | null = null;
    let writeDone = false;

    const finish = (err?: Error, result?: TransportDeliveryResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else if (result) resolve(result);
    };

    socket.setTimeout(timeoutMs);

    socket.on('timeout', () => {
      if (writeDone && supportsBidirectionalAck && ackReceived === null) {
        finish(undefined, {
          deliveryConfirmation: 'device_handoff',
          hardwareStatusNote:
            'Bytes ESC/POS gravados no socket TCP, porem impressora nao respondeu ao status bidirecional DLE EOT.',
        });
        return;
      }
      finish(new PrintTransportError('TCP_TIMEOUT', `Timeout ao comunicar com impressora TCP ${host}:${port}`, true));
    });

    socket.on('error', (err) => {
      finish(
        new PrintTransportError(
          'PRINTER_OFFLINE',
          `Impressora TCP indisponível (${host}:${port}): ${err.message}`.slice(0, 220),
          true,
        ),
      );
    });

    socket.on('data', (chunk) => {
      if (chunk.length > 0 && ackReceived === null) {
        ackReceived = chunk[0] ?? null;
        if (ackReceived !== null && (ackReceived & 0x08) === 0x08) {
          finish(
            new PrintTransportError(
              'PRINTER_HARDWARE_OFFLINE',
              `Impressora ESC/POS reportou status offline (byte=0x${ackReceived.toString(16)})`,
              true,
            ),
          );
          return;
        }
        finish(undefined, {
          deliveryConfirmation: 'hardware_confirmed',
          hardwareStatusNote: `Status online da impressora confirmado via ESC/POS (DLE EOT byte=0x${ackReceived.toString(16)}); nao comprova saida mecanica de papel.`,
        });
      }
    });

    socket.on('connect', () => {
      const payload = supportsBidirectionalAck ? Buffer.concat([bytes, DLE_EOT_STATUS]) : bytes;
      socket.write(payload, (writeErr) => {
        if (writeErr) {
          finish(new PrintTransportError('TCP_WRITE_ERROR', writeErr.message, true));
          return;
        }
        writeDone = true;
        if (!supportsBidirectionalAck) {
          socket.end(() => {
            finish(undefined, {
              deliveryConfirmation: 'device_handoff',
              hardwareStatusNote:
                'Payload ESC/POS entregue ao socket TCP RAW (sem ACK bidirecional configurado).',
            });
          });
        } else {
          // Aguarda brevemente o byte DLE EOT antes de degradar para device_handoff
          setTimeout(() => {
            if (!settled) {
              finish(undefined, {
                deliveryConfirmation: 'device_handoff',
                hardwareStatusNote:
                  'Payload ESC/POS entregue ao socket TCP; sem resposta de status bidirecional dentro da janela.',
              });
            }
          }, Math.min(1200, timeoutMs));
        }
      });
    });
  });
}

const WIN_RAW_PRINT_SCRIPT = `
$ErrorActionPreference = 'Stop'
$printerName = $env:PEDEHUB_PRINTER_NAME
$filePath = $env:PEDEHUB_RAW_FILE
if ([string]::IsNullOrWhiteSpace($printerName) -or [string]::IsNullOrWhiteSpace($filePath)) {
  throw 'Parametros de impressao ausentes'
}
$bytes = [System.IO.File]::ReadAllBytes($filePath)
$sig = @'
using System;
using System.Runtime.InteropServices;
public class RawPrinterHelper {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public class DOCINFOA {
    [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
  }
  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);
}
'@
Add-Type -TypeDefinition $sig -Language CSharp
$hPrinter = [IntPtr]::Zero
if (-not [RawPrinterHelper]::OpenPrinter($printerName, [ref]$hPrinter, [IntPtr]::Zero)) {
  throw "Impressora nao encontrada no Spooler Windows: $printerName"
}
try {
  $di = New-Object RawPrinterHelper+DOCINFOA
  $di.pDocName = 'PedeHub ESC/POS Job'
  $di.pDataType = 'RAW'
  if (-not [RawPrinterHelper]::StartDocPrinter($hPrinter, 1, $di)) { throw 'StartDocPrinter falhou' }
  try {
    if (-not [RawPrinterHelper]::StartPagePrinter($hPrinter)) { throw 'StartPagePrinter falhou' }
    $ptr = [System.Runtime.InteropServices.Marshal]::AllocCoTaskMem($bytes.Length)
    try {
      [System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
      $written = 0
      if (-not [RawPrinterHelper]::WritePrinter($hPrinter, $ptr, $bytes.Length, [ref]$written) -or $written -ne $bytes.Length) {
        throw 'WritePrinter incompleto'
      }
    } finally {
      [System.Runtime.InteropServices.Marshal]::FreeCoTaskMem($ptr)
      [RawPrinterHelper]::EndPagePrinter($hPrinter) | Out-Null
    }
  } finally {
    [RawPrinterHelper]::EndDocPrinter($hPrinter) | Out-Null
  }
} finally {
  [RawPrinterHelper]::ClosePrinter($hPrinter) | Out-Null
}
`.trim();

export class DefaultPrinterTransport implements PrinterTransport {
  constructor(private readonly stateDir: string) {}

  async detectLocalPrinters(): Promise<string[]> {
    if (process.platform !== 'win32') return [];
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Get-Printer | Select-Object -ExpandProperty Name'],
        { timeout: 4000, windowsHide: true },
      );
      return stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 50);
    } catch {
      return [];
    }
  }

  async deliver(job: TransportJob, bytes: Buffer): Promise<TransportDeliveryResult> {
    if (job.connectionType === 'simulator') {
      const simDir = path.join(this.stateDir, 'simulated-prints');
      await fs.mkdir(simDir, { recursive: true });
      const safeTarget = validateSafeTarget(job.connectionTarget).replace(/[^A-Za-z0-9._-]/g, '_');
      const base = path.join(simDir, `${Date.now()}-${job.id.slice(0, 8)}-${safeTarget}`);
      await fs.writeFile(`${base}.bin`, bytes);
      await fs.writeFile(`${base}.txt`, job.renderedText, 'utf8');
      return {
        deliveryConfirmation: 'device_handoff',
        hardwareStatusNote: `Gravado no simulador ESC/POS local (${path.basename(base)}.bin) — sem hardware físico.`,
      };
    }

    if (job.connectionType === 'tcp_raw') {
      return sendTcpEscPos(job.connectionTarget, bytes, job.supportsBidirectionalAck);
    }

    if (job.connectionType === 'windows_spooler') {
      if (process.platform !== 'win32') {
        throw new PrintTransportError(
          'WINDOWS_SPOOLER_UNAVAILABLE',
          `Spooler Windows indisponível nesta plataforma (${process.platform})`,
          false,
        );
      }
      const printerName = validateSafeTarget(job.connectionTarget);
      const tmpDir = path.join(os.tmpdir(), 'pedehub-print-agent');
      await fs.mkdir(tmpDir, { recursive: true });
      const tmpFile = path.join(tmpDir, `job-${job.id}.bin`);
      await fs.writeFile(tmpFile, bytes);
      try {
        await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', WIN_RAW_PRINT_SCRIPT],
          {
            timeout: 10000,
            windowsHide: true,
            env: {
              ...process.env,
              PEDEHUB_PRINTER_NAME: printerName,
              PEDEHUB_RAW_FILE: tmpFile,
            },
          },
        );
        return {
          deliveryConfirmation: 'device_handoff',
          hardwareStatusNote: `Entregue ao Spooler Windows RAW (${printerName}) sem retorno físico de papel/corte.`,
        };
      } catch (err) {
        throw new PrintTransportError(
          'WINDOWS_SPOOLER_ERROR',
          err instanceof Error ? err.message.slice(0, 220) : 'Falha no spooler Windows',
          true,
        );
      } finally {
        await fs.rm(tmpFile, { force: true }).catch(() => undefined);
      }
    }

    throw new PrintTransportError(
      'UNSUPPORTED_CONNECTION_TYPE',
      `Tipo de conexão não suportado: ${String(job.connectionType)}`,
      false,
    );
  }
}
