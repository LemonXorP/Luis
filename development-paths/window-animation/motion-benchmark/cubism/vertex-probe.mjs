// Serialized by Playwright and run in a page containing only the supplied Cubism Core.
export async function runProbe() {
  const core = window.Live2DCubismCore;
  const moc = core.Moc.fromArrayBuffer(await (await fetch('/Mark.moc3')).arrayBuffer());
  if (!moc) throw new Error('Cubism Core could not decode Mark.moc3');
  const tolerances = {minimumResponseCanvasPx:0.1, maximumResidualCanvasPx:0.001};
  const rounded = value => Number(value.toFixed(6));
  // Common clock in 1/60 s ticks. Interpolate between neutral and signed parameter fractions.
  const keys = [[0,0],[12,0],[36,0.65],[54,0.65],[78,-0.55],[96,-0.55],[108,0],[120,0]];
  function fractionAt(tick) {
    const index = keys.findIndex(([time]) => time >= tick);
    if (index === 0) return keys[0][1];
    const [t0,p0] = keys[index-1], [t1,p1] = keys[index];
    return p0 + (p1-p0)*(tick-t0)/(t1-t0);
  }
  function coordinates(model) {
    const meshes = model.drawables.vertexPositions;
    const lengths = Array.from(model.drawables.vertexCounts, n => 2*n);
    const data = new Float32Array(lengths.reduce((a,b) => a+b,0));
    let offset = 0;
    for (let i=0; i<meshes.length; i++) {
      data.set(meshes[i],offset);
      offset += lengths[i];
    }
    return data;
  }
  function maximumDistance(a,b,scale) {
    let largest = 0;
    for (let i=0; i<a.length; i+=2) {
      largest = Math.max(largest, Math.hypot(a[i]-b[i],a[i+1]-b[i+1])*scale);
    }
    if (!Number.isFinite(largest)) throw new Error('Non-finite native vertex positions');
    return largest;
  }
  function replay(id, hz, commonSamples, comparison) {
    const model = core.Model.fromMoc(moc);
    if (!model) throw new Error('Failed to instantiate the native model');
    try {
      const params = model.parameters;
      const index = params.ids.indexOf(id);
      if (index < 0) throw new Error('Missing native parameter ' + id);
      const min = params.minimumValues[index], center = params.defaultValues[index], max = params.maximumValues[index];
      const scale = model.canvasinfo.PixelsPerUnit;
      const holdStarts = new Set([36,78,108]);
      let rest, held, peak=0, hold=0, crossRate=0, residual=0;
      for (let tick=0; tick<=120; tick+=60/hz) {
        const fraction = fractionAt(tick);
        params.values[index] = center + fraction * (fraction>=0 ? max-center : center-min);
        model.update();
        const current = coordinates(model);
        if (!rest) rest = current;
        peak = Math.max(peak,maximumDistance(current,rest,scale));
        if (holdStarts.has(tick)) held = current;
        if ((tick>36 && tick<=54) || (tick>78 && tick<=96) || tick>108) {
          hold = Math.max(hold,maximumDistance(current,held,scale));
        }
        if (tick>=108) residual = Math.max(residual,maximumDistance(current,rest,scale));
        if (tick%2 === 0) {
          if (comparison) crossRate = Math.max(crossRate,maximumDistance(current,commonSamples.get(tick),scale));
          else commonSamples.set(tick,current);
        }
      }
      return {
        hz, frames:hz*2+1, parameterRange:[min,center,max], drawables:model.drawables.count,
        vertices:rest.length/2, pixelsPerUnit:scale, maxTravelCanvasPx:rounded(peak),
        maxHoldDriftCanvasPx:rounded(hold), maxReturnResidualCanvasPx:rounded(residual),
        maxCommonTimeDeltaCanvasPx:comparison ? rounded(crossRate) : null,
        passed:peak>tolerances.minimumResponseCanvasPx && Math.max(hold,residual,crossRate)<=tolerances.maximumResidualCanvasPx
      };
    } finally {
      model.release();
    }
  }
  try {
    const cases = ['ParamHairFront','ParamEyeBallX','ParamAngleX'].map(id => {
      const samples = new Map();
      return {id, runs:[replay(id,30,samples,false),replay(id,60,samples,true)]};
    });
    const version = core.Version.csmGetVersion();
    return {coreVersion:[version>>>24,(version>>>16)&255,version&65535].join('.'),
      trackKeysAt60Hz:keys, tolerances, cases, passed:cases.every(c => c.runs.every(r => r.passed))};
  } finally {
    moc._release();
  }
}
