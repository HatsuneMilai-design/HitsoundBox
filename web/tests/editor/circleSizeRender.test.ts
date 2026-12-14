import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawDerivedObject, type DrawParams } from '@/editor/playfield/objectRenderer';
import { defaultBodyRadius } from '@/editor/playfield/defaultSliderBody';
import { circleSkin, rgbCss, visualCircleRadius } from '@/editor/playfield/objectSkin';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG } from '@/editor/skin/types';

function render(kind: 'circle' | 'slider', cs: number, custom: boolean) {
  const data = createEmptyBeatmapData();data.difficulty.cs=cs;
  data.timingPoints=[{time:0,beatLength:500,meter:4,sampleSet:'normal',sampleIndex:0,volume:100,uninherited:true,effects:0}];
  data.hitObjects=[kind==='circle'?createCircle({id:'c',x:80,y:180,time:5000}):createSlider({id:'s',x:80,y:180,time:5000,spanCount:3,pixelLength:280,curvePoints:[{x:80,y:180,type:'L'},{x:360,y:180}]})];
  const derived=new EditorDerivedState(new EditorBeatmap(data)), radius=visualCircleRadius(derived.circleRadius);
  const shapes: {kind:string;x:number;y:number;radius:number;paint:unknown;width:number}[]=[],numbers:{font:string;paint:unknown;y:number}[]=[],bodyArgs:unknown[][]=[];
  let arc={x:0,y:0,radius:0};const stack: {alpha:number;fill:unknown;stroke:unknown;width:number}[]=[];
  const ctx={globalAlpha:1,fillStyle:'' as unknown,strokeStyle:'' as unknown,lineWidth:1,font:'',
    beginPath(){},closePath(){},translate(){},rotate(){},moveTo(){},lineTo(){},drawImage(){},setLineDash(){},
    createLinearGradient(){return{addColorStop(){}};},arc(x:number,y:number,radius:number){arc={x,y,radius};},
    fill(){shapes.push({kind:'fill',...arc,paint:ctx.fillStyle,width:ctx.lineWidth});},
    stroke(){shapes.push({kind:'stroke',...arc,paint:ctx.strokeStyle,width:ctx.lineWidth});},
    fillText(_text:string,_x:number,y:number){numbers.push({font:ctx.font,paint:ctx.fillStyle,y});},
    save(){stack.push({alpha:ctx.globalAlpha,fill:ctx.fillStyle,stroke:ctx.strokeStyle,width:ctx.lineWidth});},
    restore(){const old=stack.pop()!;ctx.globalAlpha=old.alpha;ctx.fillStyle=old.fill;ctx.strokeStyle=old.stroke;ctx.lineWidth=old.width;},
  };
  drawDerivedObject({ctx:ctx as unknown as CanvasRenderingContext2D,time:4800,preempt:derived.preempt,fadeIn:derived.fadeIn,radius,scale:derived.circleScale,mode:'editor',skin:custom?new CustomSkinRenderer({},DEFAULT_SKIN_CONFIG):null,
    comboColourOf:()=>[52,211,153],comboNumberOf:()=>2,bodyCache:{get:(...args:unknown[])=>{bodyArgs.push(args);return null;}}} as DrawParams,derived.objects[0]);
  const judge=derived.circleRadius;derived.dispose();return{shapes,numbers,bodyArgs,radius,judge};
}

describe('circle size only: preserve the flat appearance and shared slider parts',()=>{
  it.each([3,5,7])('CS%s circle/head/endpoints stay 2 percent wider than the unchanged default body',cs=>{
    const circle=render('circle',cs,false),slider=render('slider',cs,false);
    const expected=defaultBodyRadius(circle.judge)*1.02,large=(value:typeof circle)=>value.shapes.filter(shape=>shape.kind==='fill'&&shape.radius>8);
    expect(large(circle)).toHaveLength(1);expect(large(slider).length).toBeGreaterThan(1);
    const skin=circleSkin([52,211,153],false);
    for(const rec of [circle,slider]){
      for(const fill of large(rec)){expect(fill.radius).toBe(expected);expect(fill.paint).toBe(rgbCss(skin.core));}
      const rings=rec.shapes.filter(shape=>shape.kind==='stroke'&&shape.width===rec.radius*.15);
      expect(rings.length).toBeGreaterThan(0);for(const ring of rings){expect(ring.radius+ring.width/2).toBeCloseTo(expected,8);expect(ring.paint).toBe(rgbCss(skin.ring));}
    }
    expect(slider.bodyArgs[0][2]).toBe(slider.radius);expect(slider.bodyArgs[0][6]).toBe('default');
    expect(circle.numbers).toEqual(render('circle',cs,true).numbers); // unchanged font, colour and baseline
  });

  it('custom Legacy missing-image fallback keeps its original radius and node circles',()=>{
    const rec=render('slider',5,true),fills=rec.shapes.filter(shape=>shape.kind==='fill'&&shape.radius>8);
    expect(fills.length).toBeGreaterThan(1);expect(fills.every(fill=>fill.radius===rec.radius)).toBe(true);
    expect(rec.bodyArgs[0][2]).toBe(rec.radius);expect(rec.bodyArgs[0][6]).toBe('legacy');
  });
});
