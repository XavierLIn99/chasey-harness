import { ui } from './interface-language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type { StructureResult } from './structure-types';

type Geometry = NonNullable<StructureResult['structure']>;
type Vec = [number,number,number];
const initialView = {yaw:-0.55,pitch:0.43,zoom:1};
const palette:Record<string,string> = {H:'#e2e8f0',C:'#536272',N:'#406ad2',O:'#dc574d',F:'#6ca978',Si:'#bc915a',S:'#c3ab35',P:'#cc8746',Cu:'#b9784b',Zn:'#8d95b3',Al:'#a4a5af',Fe:'#ae694c',Ni:'#68896e',Pt:'#9895aa',Au:'#cead4e',Ag:'#9ca3ad',Cl:'#65a05b'};
function color(symbol:string) {
  if (palette[symbol]) return palette[symbol];
  const hue = Array.from(symbol).reduce((v,c)=>v*31+c.charCodeAt(0),0)*137%360;
  return 'hsl('+hue+' 42% 55%)';
}

function sceneBounds(structure:Geometry) {
  const corners:Vec[]=[];
  const min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
  function extend(p:Vec){for(let k=0;k<3;k++){min[k]=Math.min(min[k],p[k]);max[k]=Math.max(max[k],p[k]);}}
  for(let mask=0;mask<8;mask++){
    const point:Vec=[0,0,0];
    structure.cell.forEach((v,k)=>{if(mask & (1<<k)) for(let n=0;n<3;n++) point[n]+=v[n];});
    extend(point);corners.push(point);
  }
  structure.cartesian.forEach(extend);
  const center:Vec=[(min[0]+max[0])/2,(min[1]+max[1])/2,(min[2]+max[2])/2];
  const radius = Math.max(1e-6,Math.hypot(max[0]-min[0],max[1]-min[1],max[2]-min[2])/2);
  return {center,radius,corners};
}

export function StructureScene({structure,positions}:{structure:Geometry;positions:Vec[]}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{x:number;y:number;pointer:number}|undefined>(undefined);
  const [view,setView] = useState(initialView);
  const [size,setSize] = useState({width:640,height:360});
  const {center,radius,corners} = useMemo(()=>sceneBounds(structure),[structure]);
  const elements = useMemo(()=>{const counts=new Map<string,number>();for(const symbol of structure.symbols)counts.set(symbol,(counts.get(symbol) ?? 0)+1);return [...counts];},[structure.symbols]);
  function rotate(x:number,y:number){setView(v=>({...v,yaw:v.yaw+x,pitch:Math.max(-Math.PI/2,Math.min(Math.PI/2,v.pitch+y))}));}
  function zoom(factor:number){setView(v=>({...v,zoom:Math.min(4,Math.max(.4,v.zoom*factor))}));}
  useEffect(()=>{
    const element=canvas.current;if(!element)return;
    const observer=new ResizeObserver(entries=>{const r=entries[0].contentRect;setSize({width:r.width,height:r.height});});
    observer.observe(element);return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const element=canvas.current;if(!element)return;
    const ctx=element.getContext('2d');if(!ctx || !size.width || !size.height)return;
    const dpr=Math.min(2,window.devicePixelRatio||1);
    const {width,height}=size;
    const w=Math.round(width*dpr),h=Math.round(height*dpr);
    if(element.width!==w || element.height!==h){element.width=w;element.height=h;}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,width,height);
    const scale = .44*Math.min(width,height)*view.zoom/radius;
    const cy=Math.cos(view.yaw),sy=Math.sin(view.yaw),cp=Math.cos(view.pitch),sp=Math.sin(view.pitch);
    function project(p:Vec):Vec{
      const x=p[0]-center[0],y=p[1]-center[1],z=p[2]-center[2];
      const depth=x*sy+y*cy;
      return [width/2+(x*cy-y*sy)*scale,height/2-(z*cp+depth*sp)*scale,depth*cp-z*sp];
    }
    const pts=corners.map(project);
    ctx.strokeStyle='#899ab1';ctx.lineWidth=1;ctx.beginPath();
    for(let idx=0;idx<8;idx++)for(let axis=0;axis<3;axis++){
      const other=idx^(1<<axis);
      if(idx<other){ctx.moveTo(pts[idx][0],pts[idx][1]);ctx.lineTo(pts[other][0],pts[other][1]);}
    }
    ctx.stroke();ctx.fillStyle='#566980';ctx.font='12px system-ui';
    for(let n=0;n<3;n++){const q=pts[1<<n];ctx.fillText('abc'[n],q[0]+4,q[1]-3);}
    const atomRadius=Math.max(2.5,Math.min(12,scale*.37));
    const projected=positions.map((p,i)=>({p:project(p),symbol:structure.symbols[i]})).sort((a,b)=>b.p[2]-a.p[2]);
    for(const {p,symbol} of projected) {
      const r=atomRadius*(symbol==='H'?.69:1);
      ctx.beginPath();ctx.arc(p[0],p[1],r,0,Math.PI*2);ctx.fillStyle=color(symbol);ctx.fill();
      ctx.strokeStyle='#35465a88';ctx.lineWidth=.8;ctx.stroke();
    }
  },[positions,structure,center,radius,corners,size,view]);
  return <figure className="structure-scene"><div className="structure-viewport">
    <canvas ref={canvas} tabIndex={0} aria-label={ui("三维结构，共 ")+positions.length+ui(" 个原子；可拖动或用方向键旋转")} role="img"
      onKeyDown={e=>{const shifts:Record<string,[number,number]>={ArrowLeft:[-.15,0],ArrowRight:[.15,0],ArrowUp:[0,.15],ArrowDown:[0,-.15]};
        if(shifts[e.key]){e.preventDefault();rotate(...shifts[e.key]);}}}
      onPointerDown={e=>{drag.current={x:e.clientX,y:e.clientY,pointer:e.pointerId};e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={e=>{const d=drag.current;if(!d||d.pointer!==e.pointerId)return;rotate((e.clientX-d.x)*.012,(e.clientY-d.y)*.012);d.x=e.clientX;d.y=e.clientY;}}
      onPointerUp={()=>{drag.current=undefined;}} onLostPointerCapture={()=>{drag.current=undefined;}}/>
    <div className="structure-camera"><button type="button" aria-label={ui("放大结构")} onClick={()=>zoom(1.25)}><ZoomIn size={16}/></button>
      <button type="button" aria-label={ui("缩小结构")} onClick={()=>zoom(.8)}><ZoomOut size={16}/></button>
      <button type="button" aria-label={ui("重置视角")} onClick={()=>setView(initialView)}><RotateCcw size={15}/></button></div>
    </div><figcaption><span>{ui("拖动旋转")}</span><div>{elements.map(([s,n])=><span key={s}><i style={{backgroundColor:color(s)}}/>{s} × {n}</span>)}</div></figcaption></figure>;
}
