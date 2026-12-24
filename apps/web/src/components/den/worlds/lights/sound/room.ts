import { buffer, chain, fillNoise, filter, gain } from "./parts";

/**
 * The air of the place, steady and without events. With nobody in it the hall is wide, low and
 * empty; with people about it is closer, and somewhere a transformer hums. Without power there is
 * next to nothing left.
 */
export class Room {
  private readonly wide: GainNode;
  private readonly close: GainNode;
  private readonly hum: GainNode;
  private readonly sources: AudioScheduledSourceNode[] = [];

  constructor(
    private readonly context: BaseAudioContext,
    out: AudioNode,
  ) {
    this.wide = gain(context);
    this.close = gain(context);
    this.hum = gain(context);
    for (const layer of [this.wide, this.close, this.hum]) layer.connect(out);
    // Two loops of different length: together they don't come round again for minutes.
    chain(this.loop("wide air", 23), filter(context, "lowpass", 135, 0.5), this.wide);
    chain(this.loop("near air", 17), filter(context, "bandpass", 330, 0.5), this.close);
    for (const [hz, loud] of [
      [100, 1],
      [150, 0.3],
      [200, 0.36],
      [300, 0.12],
    ] as const) {
      const part = gain(context, loud);
      const source = context.createOscillator();
      source.frequency.value = hz;
      source.start();
      this.sources.push(source);
      chain(source, part, this.hum);
    }
  }

  private loop(name: string, seconds: number): AudioBufferSourceNode {
    const source = this.context.createBufferSource();
    const fill = (data: Float32Array, rate: number) => fillNoise(data, "brown", rate);
    source.buffer = buffer(this.context, name, seconds, fill, 2);
    source.loop = true;
    source.start(0, Math.random() * seconds);
    this.sources.push(source);
    return source;
  }

  /** `people` and `power` 0..1, reached after `seconds`. */
  set(people: number, power: number, seconds: number): void {
    const now = this.context.currentTime;
    const follow = (param: AudioParam, value: number) => {
      param.cancelScheduledValues(now);
      param.setTargetAtTime(value, now, Math.max(0.05, seconds / 3));
    };
    follow(this.wide.gain, 0.001 + power * (0.016 - 0.009 * people));
    follow(this.close.gain, power * (0.0025 + 0.009 * people));
    follow(this.hum.gain, power * people * 0.0016);
  }

  stop(): void {
    for (const source of this.sources) source.stop();
  }
}
