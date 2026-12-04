import { join } from 'node:path';
import { exec } from './helpers.ts';

const length = (value: number) => value.toFixed(4);
const codec = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];

export type DemoTimeline = { openingEnd: number; tourStart: number; tourEnd: number; endCard: number };

function segment(input: number, start: number, end: number, seconds: number, label: string) {
  const speed = length(seconds / (end - start));
  return '[' + input + ':v]trim=start=' + length(start) + ':end=' + length(end) +
    ',setpts=(PTS-STARTPTS)*' + speed + ',fps=30,tpad=stop_mode=clone:stop_duration=0.1,trim=duration=' +
    seconds + ',setsar=1,format=yuv420p[' + label + ']';
}

function still(input: number, seconds: number, label: string) {
  return '[' + input + ':v]trim=duration=' + seconds + ',setpts=PTS-STARTPTS,setsar=1,format=yuv420p[' + label + ']';
}

export async function encodeDemoVideos(raw: string, finalFrame: string, directory: string, times: DemoTimeline) {
  const short = join(directory, 'codebase-atlas-tour-15s.mp4');
  const full = join(directory, 'codebase-atlas-30s.mp4');
  const ffmpeg = ['-hide_banner', '-loglevel', 'error', '-y', '-i', raw];
  const image = ['-loop', '1', '-framerate', '30', '-i', finalFrame];
  const motion = segment(0, times.tourStart, times.tourEnd, 14, 'motion');
  await exec('ffmpeg', [...ffmpeg, ...image, '-filter_complex',
    [motion, still(1, 1, 'source'), '[motion][source]concat=n=2:v=1:a=0[video]'].join(';'),
    '-map', '[video]', '-t', '15', ...codec, short], { timeout: 120000 });
  await exec('ffmpeg', [...ffmpeg, '-i', short, ...image, '-filter_complex', [
    segment(0, 0, times.openingEnd, 2.5, 'terminal'),
    segment(0, times.openingEnd, times.tourStart, 3.5, 'index'),
    '[1:v]setpts=PTS-STARTPTS,setsar=1,format=yuv420p[tour]',
    still(2, 5, 'declaration'),
    segment(0, times.endCard, times.endCard + 3.9, 4, 'end'),
    '[terminal][index][tour][declaration][end]concat=n=5:v=1:a=0[video]',
  ].join(';'), '-map', '[video]', '-t', '30', ...codec, full], { timeout: 120000 });
}
