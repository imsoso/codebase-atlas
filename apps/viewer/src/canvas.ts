import 'pixi.js/unsafe-eval';
import { Application, Container, Graphics, Text, TextStyle } from 'pixi.js';
import { center } from '../../../packages/graph-schema/src/index.ts';
import { focusedSymbolLabel, toScreen } from '../../../packages/map-view/src/index.ts';
import type { Camera, SceneNode, VisibleScene } from '../../../packages/map-view/src/index.ts';
import type { EdgeKind } from '../../../packages/graph-schema/src/index.ts';

const edgeColors: Record<EdgeKind, number> = { import: 0x7dabc5, typeImport: 0xabb2ca, reexport: 0x7be4c0, staticCall: 0xebba7e, nativeBridge: 0xc99df2 };
const ink = 0xe6edf4;
const mint = 0x90ebc9;
const amber = 0xffbc71;
const mono = '"SFMono-Regular", Consolas, "Liberation Mono", monospace';

export async function createCanvas(element: HTMLDivElement) {
  const app = new Application();
  await app.init({ preference: 'webgl', antialias: true, autoStart: false, backgroundAlpha: 0, resolution: Math.min(devicePixelRatio, 2), autoDensity: true });
  element.appendChild(app.canvas);
  app.canvas.setAttribute('aria-label', '代码架构地图');
  app.canvas.setAttribute('role', 'img');

  const regions = new Graphics();
  const arrows = new Graphics();
  const shapes = new Graphics();
  const labels = new Container();
  app.stage.addChild(regions, arrows, shapes, labels);
  const pool = new Map<string, { title: Text; meta: Text }>();
  const styles = new Map<string, TextStyle>();

  function style(size: number, color: number, strong: boolean) {
    const key = size + ':' + color + ':' + strong;
    let value = styles.get(key);
    if (!value) {
      value = new TextStyle({ fontFamily: mono, fontSize: size, fontWeight: strong ? '600' : '400', fill: color });
      styles.set(key, value);
    }
    return value;
  }

  function draw(scene: VisibleScene, camera: Camera) {
    const { width, height } = camera.viewport;
    if (app.screen.width !== width || app.screen.height !== height) app.renderer.resize(width, height);
    regions.clear();
    arrows.clear();
    shapes.clear();

    const scale = camera.base * camera.zoom;
    const markers = new Set<string>();
    const dims = (node: SceneNode) => {
      const start = toScreen(camera, node.bounds);
      return { ...start, w: Math.max(node.selected ? 8 : 1, node.bounds.width * scale), h: Math.max(node.selected ? 8 : 1, node.bounds.height * scale) };
    };
    for (const node of scene.regions) {
      const { x, y, w, h } = dims(node);
      regions.roundRect(x, y, w, h, 9)
        .fill({ color: 0x152331, alpha: 0.52 })
        .stroke({ width: 1, color: node.selected ? 0x47776c : 0x2f4354, alpha: .8 });
    }

    for (const link of scene.edges) {
      const a = toScreen(camera, link.from), b = toScreen(camera, link.to);
      const dx = b.x - a.x, dy = b.y - a.y;
      const length = Math.hypot(dx, dy);
      if (length < 4) continue;
      const ux = dx / length, uy = dy / length;
      const color = link.selected ? mint : edgeColors[link.edge.kind];
      const alpha = link.selected ? 1 : link.dimmed ? .19 : link.edge.kind === 'typeImport' ? .36 : .54;
      const dashed = link.edge.kind === 'typeImport' || link.edge.kind === 'staticCall' || link.edge.kind === 'nativeBridge';
      if (dashed && length < 4000) {
        for (let i = 0; i < length; i += 13) {
          const end = Math.min(i + 6, length);
          arrows.moveTo(a.x + ux * i, a.y + uy * i).lineTo(a.x + ux * end, a.y + uy * end);
        }
      } else arrows.moveTo(a.x, a.y).lineTo(b.x, b.y);
      arrows.stroke({ width: link.selected ? 2.8 : 1.4, color, alpha });
      const arrow = link.selected ? 8 : 5;
      arrows.poly([b.x, b.y, b.x - ux * arrow - uy * arrow * .65, b.y - uy * arrow + ux * arrow * .65,
        b.x - ux * arrow + uy * arrow * .65, b.y - uy * arrow - ux * arrow * .65]).fill({ color, alpha });
    }

    for (const node of scene.nodes) {
      const { x, y, w, h } = dims(node);
      const active = Boolean(node.selected);
      const module = node.kind === 'module';
      const symbol = node.kind === 'symbol';
      const stroke = active ? mint : node.heat ? 0xb98756 : node.entry ? 0x55807b : module ? 0x43596b : 0x365367;
      const fill = active ? 0x23483f : module ? 0x1e2c3a : symbol ? 0x202f3d : 0x203345;
      if (active) {
        shapes.roundRect(x - 4, y - 4, w + 8, h + 8, 11).stroke({ color: mint, alpha: .19, width: 3 });
      }
      shapes.roundRect(x, y, w, h, Math.min(module ? 11 : 7, w / 4, h / 4))
        .fill({ color: fill, alpha: module ? .95 : .98 }).stroke({ width: active ? 2 : 1, color: stroke });
      if ((module || node.entry) && w > 38 && h > 28) {
        shapes.roundRect(x + 11, y + 10, node.entry ? 10 : 17, 3, 1.5).fill({ color: node.entry ? mint : 0x7893a6, alpha: .85 });
      }
      if (node.heat) shapes.circle(x + w - Math.min(11, w * .2), y + Math.min(11, h * .2), Math.min(3.7, w / 6, h / 6)).fill(amber);
      if (!scene.labels.has(node.id)) continue;
      const midpoint = toScreen(camera, center(node.bounds));
      const titleSize = module ? Math.min(20, Math.max(12, Math.round(w / 14))) : active ? 16 : 12;
      const compact = focusedSymbolLabel(node, camera);
      const pill = !compact && w < 48;
      if (compact) {
        shapes.roundRect(compact.x, compact.y, compact.width, compact.height, 7)
          .fill({ color: 0x23483f }).stroke({ width: 1.5, color: mint });
      }
      const showMeta = !compact && !pill && (module || symbol && active) && h > 52 && w > 96;
      const visibleWidth = pill
        ? Math.min(width - 24, 156)
        : Math.max(32, Math.min(width - 24, w - 16));
      const maximumChars = Math.max(4, Math.floor((compact ? compact.width - 15 : visibleWidth) / (titleSize * .6)));
      const title = module && !active && node.label.length > maximumChars ? node.label.split('/').at(-1)! : node.label;
      const name = active && !compact || title.length <= maximumChars ? title : title.slice(0, maximumChars - 1) + '…';
      if (pill) {
        const pillWidth = Math.max(36, Math.min(visibleWidth + 12, name.length * titleSize * .62 + 14));
        shapes.roundRect(midpoint.x - pillWidth / 2, midpoint.y - 10, pillWidth, 20, 5)
          .fill({ color: 0x13202c, alpha: .9 }).stroke({ width: 1, color: node.entry ? 0x55807b : 0x354b5c, alpha: .85 });
      }
      let item = pool.get(node.id);
      if (!item) {
        item = { title: new Text(), meta: new Text() };
        item.title.anchor.set(.5);
        item.meta.anchor.set(.5);
        labels.addChild(item.title, item.meta);
        pool.set(node.id, item);
      }
      markers.add(node.id);
      item.title.text = name;
      item.title.style = style(titleSize, active ? mint : ink, module || active);
      item.title.position.set(midpoint.x, midpoint.y - (showMeta ? 8 : 0));
      item.title.visible = true;
      if (showMeta) {
        item.meta.text = node.subtitle ?? '';
        item.meta.style = style(11, 0x97adbd, false);
        item.meta.position.set(midpoint.x, midpoint.y + 13);
      }
      item.meta.visible = showMeta;
      if (active) {
        labels.setChildIndex(item.title, labels.children.length - 1);
        labels.setChildIndex(item.meta, labels.children.length - 1);
      }
    }
    for (const [id, item] of pool) {
      if (markers.has(id)) continue;
      item.title.destroy();
      item.meta.destroy();
      pool.delete(id);
    }
    app.canvas.dataset.level = scene.level;
    app.canvas.dataset.selected = scene.nodes.find(node => node.selected)?.id ?? '';
    app.canvas.dataset.labels = scene.nodes.filter(node => scene.labels.has(node.id)).map(node => node.label).join('|');
    app.render();
  }

  return {
    draw,
    destroy() { app.destroy({ removeView: true }, { children: true }); },
  };
}
