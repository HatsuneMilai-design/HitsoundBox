// sliderPath 测试。期望值手工推导自
// ppy/osu osu.Game/Rulesets/Objects/SliderPath.cs（段划分、ExpectedDistance 截短/延长、PositionAt）、
// osu.Game/Rulesets/Objects/Legacy/ConvertHitObjectParser.cs（红锚点隐式段、legacy P/C 规则）、
// ppy/osu-framework osu.Framework/Utils/PathApproximator.cs + CircularArcProperties.cs（细分公式）。
import { describe, expect, it } from 'vitest';
import type { PathPoint } from '@/editor/beatmap/types';
import {
  bezierToPiecewiseLinear,
  bSplineToPiecewiseLinear,
  catmullToPiecewiseLinear,
  circularArcProperties,
  circularArcToPiecewiseLinear,
  computeSliderPath,
  linearToPiecewiseLinear,
  positionAt,
  segmentControlPoints,
  type Vec2,
} from '@/editor/objects/sliderPath';

function pt(x: number, y: number, type?: 'L' | 'B' | 'P' | 'C'): PathPoint {
  return type === undefined ? { x, y } : { x, y, type };
}

function expectVec(actual: Vec2, x: number, y: number, delta = 1e-4): void {
  expect(actual.x).toBeCloseTo(x, 4);
  expect(actual.y).toBeCloseTo(y, 4);
  void delta;
}

describe('linearToPiecewiseLinear', () => {
  it('恒等返回输入点', () => {
    const points: Vec2[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
    expect(linearToPiecewiseLinear(points)).toEqual(points);
  });
});

describe('Linear 路径', () => {
  const points = [pt(0, 0, 'L'), pt(100, 0), pt(100, 100)];

  it('折线=输入点，总长=200', () => {
    const c = computeSliderPath(points);
    expect(c.path).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]);
    expect(c.distance).toBeCloseTo(200, 10);
    expect(c.calculatedDistance).toBeCloseTo(200, 10);
    expect(c.cumulativeLength).toEqual([0, 100, 200]);
  });

  it('positionAt 逐段插值', () => {
    const c = computeSliderPath(points);
    expectVec(positionAt(c, 0), 0, 0);
    expectVec(positionAt(c, 0.25), 50, 0);
    expectVec(positionAt(c, 0.5), 100, 0); // 恰好落在折点上
    expectVec(positionAt(c, 0.75), 100, 50);
    expectVec(positionAt(c, 1), 100, 100);
  });

  it('positionAt clamp 到 [0,1]', () => {
    const c = computeSliderPath(points);
    expectVec(positionAt(c, -0.5), 0, 0);
    expectVec(positionAt(c, 1.5), 100, 100);
  });

  it('空路径：distance=0，positionAt 回退 (0,0)', () => {
    const c = computeSliderPath([]);
    expect(c.path).toEqual([]);
    expect(c.distance).toBe(0);
    expectVec(positionAt(c, 0.5), 0, 0);
  });

  it('单点路径：distance=0，positionAt 恒为该点', () => {
    const c = computeSliderPath([pt(50, 60, 'L')]);
    expect(c.path).toEqual([{ x: 50, y: 60 }]);
    expect(c.distance).toBe(0);
    expectVec(positionAt(c, 0.3), 50, 60);
  });

  it('首点无 type 时按 Linear 处理（ppy ControlPoints[start].Type ?? LINEAR）', () => {
    const c = computeSliderPath([pt(0, 0), pt(100, 0)]);
    expect(c.distance).toBeCloseTo(100, 10);
  });
});

describe('Perfect 曲线', () => {
  // (100,100),(150,150),(200,100) 在圆心 (150,100) 半径 50 的圆上，扫过上半圆 θ=π。
  const points = [pt(100, 100, 'P'), pt(150, 150), pt(200, 100)];

  it('circularArcProperties：圆心/半径/张角', () => {
    const p = circularArcProperties([{ x: 100, y: 100 }, { x: 150, y: 150 }, { x: 200, y: 100 }]);
    expect(p.isValid).toBe(true);
    expect(p.centre.x).toBeCloseTo(150, 4);
    expect(p.centre.y).toBeCloseTo(100, 4);
    expect(p.radius).toBeCloseTo(50, 4);
    expect(p.thetaRange).toBeCloseTo(Math.PI, 6);
    expect(p.direction).toBe(-1); // 从 A 经 B 到 C 是顺时针（屏幕坐标 y 向下）
  });

  it('细分点数 = max(2, ceil(θ / (2·acos(1−0.1/r))))', () => {
    // ceil(π / (2·acos(1−0.002))) = ceil(24.8248…) = 25
    const sub = circularArcToPiecewiseLinear([{ x: 100, y: 100 }, { x: 150, y: 150 }, { x: 200, y: 100 }]);
    expect(sub.length).toBe(25);
  });

  it('半圆弧长 ≈ πr（折线略短），端点精确', () => {
    const c = computeSliderPath(points);
    // 24 段弦：24 × 2·50·sin(π/48) ≈ 156.967
    expect(c.distance).toBeGreaterThan(156.9);
    expect(c.distance).toBeLessThan(Math.PI * 50);
    expectVec(c.path[0], 100, 100, 1e-3);
    expectVec(c.path[c.path.length - 1], 200, 100, 1e-3);
  });

  it('positionAt(0.5) ≈ 弧顶 (150,150)', () => {
    const c = computeSliderPath(points);
    const mid = positionAt(c, 0.5);
    expect(mid.x).toBeCloseTo(150, 0);
    expect(mid.y).toBeCloseTo(150, 0);
  });

  it('三点共线（v≥128）：外接圆无效 → 退化 B-spline（同三点 Bezier）', () => {
    const colinear = [pt(0, 0, 'P'), pt(50, 0), pt(100, 0)];
    const c = computeSliderPath(colinear, { formatVersion: 128 });
    const bezier = bezierToPiecewiseLinear([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }]);
    expect(c.path).toEqual(bezier);
    expect(c.distance).toBeCloseTo(100, 6);
    expectVec(positionAt(c, 0.5), 50, 0, 1e-3);
  });

  it('三点共线（v<128）：解析层规则转换为 Linear 段', () => {
    const segs = segmentControlPoints([pt(0, 0, 'P'), pt(50, 0), pt(100, 0)], 14);
    expect(segs).toHaveLength(1);
    expect(segs[0].type).toBe('L');
    // v≥128 不做该转换
    const segs128 = segmentControlPoints([pt(0, 0, 'P'), pt(50, 0), pt(100, 0)], 128);
    expect(segs128[0].type).toBe('P');
  });

  it('非三点 P 段退化为 Bezier（ppy calculateSubPath fallthrough）', () => {
    const four = [pt(0, 0, 'P'), pt(50, 50), pt(100, 0), pt(150, 50)];
    const c = computeSliderPath(four);
    const bezier = bezierToPiecewiseLinear([{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }, { x: 150, y: 50 }]);
    expect(c.path).toEqual(bezier);
    expectVec(c.path[0], 0, 0);
    expectVec(c.path[c.path.length - 1], 150, 50);
  });

  it('超大圆弧（细分点数 ≥1000）退化为 Bezier', () => {
    // 半径 ≈1.3e6、θ≈0.7896 → subPoints = ceil(1006.5) = 1007 ≥ 1000 → break → B-spline
    const huge = [pt(0, 0, 'P'), pt(500000, 100000), pt(1000000, 0)];
    const c = computeSliderPath(huge);
    const bezier = bezierToPiecewiseLinear([{ x: 0, y: 0 }, { x: 500000, y: 100000 }, { x: 1000000, y: 0 }]);
    expect(c.path).toEqual(bezier);
    expect(c.path.length).not.toBe(1007);
  });

  it('极小半径（2r ≤ 0.1）只取 2 个细分点', () => {
    // (0,0),(0.02,0.04),(0.04,0)：外接圆半径 0.025（2r=0.05 ≤ 0.1），叉积 0.0016 > 1e-3 仍是有效弧
    const sub = circularArcToPiecewiseLinear([{ x: 0, y: 0 }, { x: 0.02, y: 0.04 }, { x: 0.04, y: 0 }]);
    expect(sub.length).toBe(2);
    expectVec(sub[0], 0, 0, 1e-3);
    expectVec(sub[1], 0.04, 0, 1e-3);
  });
});

describe('Catmull 曲线', () => {
  const points = [pt(0, 0, 'C'), pt(100, 0), pt(100, 100), pt(200, 100)];

  it('每对相邻点 50 等分 ×2 采样（含端点镜像延拓）', () => {
    const sub = catmullToPiecewiseLinear([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 100 }]);
    // 3 对 × (50 × 2) = 300；结点处相邻对有重复顶点（ppy 原样保留）
    expect(sub.length).toBe(300);
    expectVec(sub[0], 0, 0);
    expectVec(sub[99], 100, 0); // 第一对 t=1 采样
    expectVec(sub[100], 100, 0); // 第二对 t=0 采样（重复）
    expectVec(sub[299], 200, 100);
  });

  it('路径端点与总长合理（关闭去抖看原始细分）', () => {
    const c = computeSliderPath(points, { optimiseCatmull: false });
    expect(c.path.length).toBe(300);
    expectVec(c.path[0], 0, 0);
    expectVec(c.path[c.path.length - 1], 200, 100);
    expect(c.distance).toBeGreaterThan(280);
    expect(c.distance).toBeLessThan(330);
  });

  it('6px 去抖优化：顶点减少但 calculatedDistance 不变（optimisedLength 簿记）', () => {
    // 相邻重复点在 Catmull 中形成 bulb（v<128 不拆段才能保留重复点在同一段内）
    const bulbPoints = [pt(0, 0, 'C'), pt(40, 0), pt(40, 0), pt(80, 0)];
    const unopt = computeSliderPath(bulbPoints, { formatVersion: 5, optimiseCatmull: false });
    const opt = computeSliderPath(bulbPoints, { formatVersion: 5, optimiseCatmull: true });
    expect(opt.path.length).toBeLessThan(unopt.path.length);
    // ppy：optimisedLength 补偿被移除的长度，总长簿记不变
    expect(Math.abs(opt.calculatedDistance - unopt.calculatedDistance)).toBeLessThan(1e-6);
    expect(Math.abs(opt.distance - unopt.distance)).toBeLessThan(1e-6);
  });

  it('默认开启 6px 去抖（与 ppy Slider 的 OptimiseCatmull=true 一致）', () => {
    const bulbPoints = [pt(0, 0, 'C'), pt(40, 0), pt(40, 0), pt(80, 0)];
    const def = computeSliderPath(bulbPoints, { formatVersion: 5 });
    const opt = computeSliderPath(bulbPoints, { formatVersion: 5, optimiseCatmull: true });
    expect(def.path).toEqual(opt.path);
  });
});

describe('Bezier / B-spline', () => {
  it('三点二次 Bezier：端点精确、对称中点 (50,50)', () => {
    const c = computeSliderPath([pt(0, 0, 'B'), pt(50, 100), pt(100, 0)]);
    expectVec(c.path[0], 0, 0);
    expectVec(c.path[c.path.length - 1], 100, 0);
    // 对称曲线：弧长中点 = 参数中点 = 0.25p0 + 0.5p1 + 0.25p2 = (50, 50)
    const mid = positionAt(c, 0.5);
    expect(mid.x).toBeCloseTo(50, 1);
    expect(mid.y).toBeCloseTo(50, 1);
    // 曲线恒在 y≥0 一侧
    for (const p of c.path) expect(p.y).toBeGreaterThanOrEqual(-1e-6);
  });

  it('平坦度达标后自适应停止（顶点数有限且 >2）', () => {
    const c = computeSliderPath([pt(0, 0, 'B'), pt(50, 100), pt(100, 0)]);
    expect(c.path.length).toBeGreaterThan(2);
    expect(c.path.length).toBeLessThan(200);
    // 弧长精确解 = 100·[(u/2)√(1+4u²) + asinh(2u)/4]₀¹ ≈ 147.894；折线略短
    expect(c.distance).toBeGreaterThan(147);
    expect(c.distance).toBeLessThan(148);
  });

  it('共线三点 Bezier 一阶平坦：输出恰好 3 点（De Casteljau 扩展近似）', () => {
    // ppy bezierApproximate：output = [p0, 0.25(l1+2l2+l3)] + 末尾补末控制点
    const sub = bezierToPiecewiseLinear([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }]);
    expect(sub).toEqual([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }]);
  });

  it('B-spline（degree < n-1）经 Boehm 节点插入转多段 Bezier：端点精确且连续', () => {
    // 5 个控制点 degree=2 → 多段 Bezier 串联
    const cps: Vec2[] = [
      { x: 0, y: 0 },
      { x: 50, y: 100 },
      { x: 100, y: 0 },
      { x: 150, y: 100 },
      { x: 200, y: 0 },
    ];
    const sub = bSplineToPiecewiseLinear(cps, 2);
    expect(sub.length).toBeGreaterThan(4);
    expectVec(sub[0], 0, 0);
    expectVec(sub[sub.length - 1], 200, 0);
    // 连续性：无异常跳变（相邻顶点距离有界）
    for (let i = 1; i < sub.length; i++) {
      const dx = sub[i].x - sub[i - 1].x;
      const dy = sub[i].y - sub[i - 1].y;
      expect(Math.hypot(dx, dy)).toBeLessThan(30);
    }
  });

  it('degree ≥ n-1 时退化为单条 Bezier（与 bezierToPiecewiseLinear 一致）', () => {
    const cps: Vec2[] = [{ x: 0, y: 0 }, { x: 50, y: 100 }, { x: 100, y: 0 }];
    expect(bSplineToPiecewiseLinear(cps, 3)).toEqual(bezierToPiecewiseLinear(cps));
  });

  it('degree < 1 抛错（ppy ArgumentOutOfRangeException）', () => {
    expect(() => bSplineToPiecewiseLinear([{ x: 0, y: 0 }, { x: 1, y: 1 }], 0)).toThrow();
  });
});

describe('段划分（红锚点语义）', () => {
  it('type 非空的点开新段，段包含边界共享点', () => {
    const segs = segmentControlPoints([pt(0, 0, 'B'), pt(50, 0), pt(100, 0, 'P'), pt(150, 50), pt(200, 0)]);
    expect(segs).toHaveLength(2);
    expect(segs[0].type).toBe('B');
    expect(segs[0].points).toEqual([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }]);
    expect(segs[1].type).toBe('P');
    expect(segs[1].points).toEqual([{ x: 100, y: 0 }, { x: 150, y: 50 }, { x: 200, y: 0 }]);
  });

  it('相邻同坐标点 = 隐式新段（重复点折叠为带 type 的共享点）', () => {
    const segs = segmentControlPoints([pt(0, 0, 'B'), pt(50, 100), pt(100, 0), pt(100, 0), pt(150, -100), pt(200, 0)]);
    expect(segs).toHaveLength(2);
    expect(segs[0].points).toEqual([{ x: 0, y: 0 }, { x: 50, y: 100 }, { x: 100, y: 0 }]);
    expect(segs[1].points).toEqual([{ x: 100, y: 0 }, { x: 150, y: -100 }, { x: 200, y: 0 }]);
  });

  it('末点重复不拆段（ppy convertPoints: endIndex == length-1 → continue）', () => {
    const segs = segmentControlPoints([pt(0, 0, 'B'), pt(50, 100), pt(100, 0), pt(100, 0)]);
    expect(segs).toHaveLength(1);
    expect(segs[0].points).toHaveLength(4);
  });

  it('legacy（v<128）Catmull 相邻重复点不拆段', () => {
    const points = [pt(0, 0, 'C'), pt(50, 50), pt(100, 0), pt(100, 0), pt(150, 50), pt(200, 0)];
    expect(segmentControlPoints(points, 5)).toHaveLength(1);
    expect(segmentControlPoints(points, 14)).toHaveLength(1);
    // v≥128 正常拆
    expect(segmentControlPoints(points, 128)).toHaveLength(2);
  });

  it('legacy Catmull 例外不含首点：首点重复仍拆段（折叠重复点）', () => {
    // ppy convertPoints: catmull 跳过条件为 endIndex > 1，endIndex==1 时仍拆
    const segs = segmentControlPoints([pt(0, 0, 'C'), pt(0, 0), pt(100, 0), pt(200, 0)], 5);
    // 折叠后 [ (0,0,C), (100,0), (200,0) ]，单段 3 点
    expect(segs).toHaveLength(1);
    expect(segs[0].points).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }]);
  });

  it('段边界处折线顶点去重（skipFirst）', () => {
    const c = computeSliderPath([pt(0, 0, 'L'), pt(100, 0, 'L'), pt(200, 0)]);
    expect(c.path).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }]);
  });

  it('红锚点折角在路径上是精确顶点', () => {
    const c = computeSliderPath([pt(0, 0, 'L'), pt(100, 0), pt(100, 0), pt(100, 100)]);
    // 两段：L(0,0→100,0) + L(100,0→100,100)
    expect(c.path).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]);
    expect(c.distance).toBeCloseTo(200, 10);
  });
});

describe('ExpectedDistance 截短/延长', () => {
  const points = [pt(0, 0, 'L'), pt(100, 0), pt(100, 100)]; // 全长 200

  it('截短：沿路径截到 150，末端落在末段方向上', () => {
    const c = computeSliderPath(points, { expectedDistance: 150 });
    expect(c.path).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }]);
    expect(c.distance).toBeCloseTo(150, 10);
    expect(c.calculatedDistance).toBeCloseTo(200, 10);
    expectVec(positionAt(c, 1), 100, 50);
  });

  it('截短到首段内：50', () => {
    const c = computeSliderPath(points, { expectedDistance: 50 });
    expect(c.path).toEqual([{ x: 0, y: 0 }, { x: 50, y: 0 }]);
    expect(c.distance).toBeCloseTo(50, 10);
  });

  it('延长：沿末段方向延长到 250', () => {
    const c = computeSliderPath(points, { expectedDistance: 250 });
    expect(c.path).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 150 }]);
    expect(c.distance).toBeCloseTo(250, 10);
    expectVec(positionAt(c, 0.5), 100, 25); // d=125 → 第二段 25px 处
  });

  it('末两路径点重合时不延长（ppy stable 兼容分支）', () => {
    const c = computeSliderPath([pt(0, 0, 'L'), pt(100, 0), pt(100, 0)], { expectedDistance: 150 });
    expect(c.distance).toBeCloseTo(100, 10); // 保持原长
    expect(c.path).toHaveLength(3);
    expectVec(positionAt(c, 1), 100, 0);
  });

  it('末两点重合但截短仍正常执行', () => {
    const c = computeSliderPath([pt(0, 0, 'L'), pt(100, 0), pt(100, 0)], { expectedDistance: 50 });
    expect(c.distance).toBeCloseTo(50, 10);
    expectVec(positionAt(c, 1), 50, 0);
  });

  it('expectedDistance=0：路径收缩为单点，distance=0', () => {
    const c = computeSliderPath(points, { expectedDistance: 0 });
    expect(c.distance).toBe(0);
    expect(c.path).toHaveLength(1);
    expectVec(positionAt(c, 0.7), 0, 0);
  });

  it('expectedDistance=null 与原长一致时不做任何调整', () => {
    const a = computeSliderPath(points, { expectedDistance: null });
    expect(a.distance).toBeCloseTo(200, 10);
    const b = computeSliderPath(points, { expectedDistance: 200 });
    expect(b.path).toEqual(a.path);
    expect(b.distance).toBeCloseTo(200, 10);
  });
});

describe('positionAt 累积长度二分', () => {
  it('中间折点精确命中', () => {
    const c = computeSliderPath([pt(0, 0, 'L'), pt(30, 0), pt(30, 40)]);
    expectVec(positionAt(c, 30 / 70), 30, 0);
  });

  it('密集折线上的插值与手算一致', () => {
    const c = computeSliderPath([pt(0, 0, 'L'), pt(10, 0), pt(10, 10), pt(20, 10), pt(20, 20)]);
    // 总长 40；d=25 → 第三段 (10,10)→(20,10) 的 5px 处
    expectVec(positionAt(c, 25 / 40), 15, 10);
  });
});
