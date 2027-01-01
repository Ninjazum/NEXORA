export function sampleCandles() {
  let seed=173, price=100;
  const random=()=> (seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296;
  return Array.from({length:2400},(_,i)=>{
    const o=price;
    price*=1+0.0012*Math.sin(i/50)+0.014*(random()-0.5);
    return {t:Date.UTC(2025,0,1)+i*3600000,o,h:Math.max(o,price)+random()/3,l:Math.min(o,price)-random()/3,c:price,v:1};
  });
}

export function parseCsv(csv) {
  const [header,...lines]=csv.trim().split(/\r?\n/);
  const fields=s=>s.split(",").map(x=>x.trim().replace(/^"(.*)"$/,"$1"));
  const names=fields(header.toLowerCase());
  if(!/^time,open,high,low,close(,volume)?$/.test(names.join(",")) || !lines.length || lines.length>10000)
    throw Error("Use time,open,high,low,close[,volume] with 1 to 10000 rows.");
  let last=-Infinity;
  return lines.map((line,i)=>{
    const row=fields(line);
    const [ts,...values]=row;
    const t=/^\d{10}$/.test(ts)?Number(ts)*1000:/^\d{13}$/.test(ts)?Number(ts):
      /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d))?$/.test(ts)?Date.parse(ts):NaN;
    const [o,h,l,c,v=0]=values.map(Number);
    if(row.length!==names.length || !Number.isFinite(t) || t<=last || values.some(x=>!x || !Number.isFinite(+x)) ||
       l<=0 || h>1e12 || v<0 || l>Math.min(o,c) || h<Math.max(o,c)) throw Error("Invalid or unordered candle at row "+(i+2));
    last=t;
    return {t,o,h,l,c,v};
  });
}
