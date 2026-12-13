// Quadros por segundo do edit de referência, lidos do próprio arquivo (Mediabunny). É a base de tempo do Edyx:
// os cortes caem nos quadros da referência e o export sai na mesma taxa.
import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';

const NOMINAL = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60];

export async function referenceFps(file: Blob): Promise<number | undefined> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return undefined;
    const stats = await track.computePacketStats(240);
    const raw = stats.averagePacketRate;
    if (!raw || !isFinite(raw)) return undefined;
    // taxa variável: arredonda pra taxa comum mais perto
    const near = NOMINAL.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a));
    return Math.abs(near - raw) < 1.5 ? near : Math.round(raw);
  } catch {
    return undefined;
  } finally {
    (input as any).dispose?.();
  }
}
