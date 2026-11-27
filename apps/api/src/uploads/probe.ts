import { execFile } from 'node:child_process';

export class ProbeError extends Error {}

export interface AudioProbe {
  durationSeconds: number;
  mime: string;
}

interface FfprobeOutput {
  format?: { format_name?: string; duration?: string };
  streams?: { codec_type?: string; duration?: string }[];
}

/** Mapeia o nome de formato do ffprobe para o MIME servido. */
function mimeFromFormat(formatName: string): string | null {
  const names = formatName.split(',');
  if (names.includes('mp3')) return 'audio/mpeg';
  if (names.includes('mp4') || names.includes('m4a')) return 'audio/mp4';
  if (names.includes('ogg')) return 'audio/ogg';
  if (names.includes('wav')) return 'audio/wav';
  if (names.includes('flac')) return 'audio/flac';
  if (names.includes('aac')) return 'audio/aac';
  return null;
}

/**
 * Valida o arquivo com ffprobe. Arquivo vazio, ilegível, sem trilha de áudio ou de
 * formato desconhecido lança ProbeError (vira 422). Falha ao executar o binário
 * (ENOENT etc.) propaga como erro comum (500).
 */
export function probeAudio(path: string, ffprobePath: string): Promise<AudioProbe> {
  return new Promise((resolve, reject) => {
    execFile(
      ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
      { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (typeof code === 'string' && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            return reject(err);
          }
          return reject(new ProbeError('Arquivo de áudio ilegível.'));
        }
        let data: FfprobeOutput;
        try {
          data = JSON.parse(stdout) as FfprobeOutput;
        } catch {
          return reject(new ProbeError('Arquivo de áudio ilegível.'));
        }
        if (!data.streams?.some((s) => s.codec_type === 'audio')) {
          return reject(new ProbeError('O arquivo não contém trilha de áudio.'));
        }
        const mime = mimeFromFormat(data.format?.format_name ?? '');
        if (!mime) return reject(new ProbeError('Formato de áudio não reconhecido.'));
        const durationSeconds = Number(data.format?.duration);
        if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
          return reject(new ProbeError('Não foi possível ler a duração do áudio.'));
        }
        resolve({ durationSeconds, mime });
      },
    );
  });
}
