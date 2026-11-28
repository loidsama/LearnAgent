import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force';
import { Button } from '../../components.jsx';
import { RecordDetail } from './RecordDetail.jsx';
import { PersonalReview } from './PersonalReview.jsx';
import { TopicReview } from './TopicReview.jsx';

const PALETTE = ['#326c54', '#8a6a3c', '#4c6a8a', '#8a4f4f', '#5f6b35', '#6a4f8a', '#3d7a72'];
const UNGROUPED = '未归类';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function neighborsOf(graph, id) {
  const out = [];
  for (const edge of graph.edges) {
    const other = edge.source === id ? edge.target : edge.target === id ? edge.source : null;
    if (other) out.push({ other, edge });
  }
  return out.sort((a, b) => b.edge.weight - a.edge.weight || a.other.localeCompare(b.other, 'zh'));
}

// 领域沿椭圆排布，考点弱锚定在自己的领域中心，跨领域关联再把各区块牵起来。
function buildLayout(graph, width, height, focus, topic) {
  if (topic) {
    const links = neighborsOf(graph, topic).slice(0, 5);
    const ids = [topic, ...links.map((link) => link.other)];
    const nodes = ids.map((id, i) => {
      const angle = ((i - 1) * Math.PI * 2) / Math.max(1, links.length) - Math.PI / 2;
      const x = width / 2 + (i ? Math.cos(angle) * Math.min(190, width * 0.3) : 0);
      const y = height / 2 + (i ? Math.sin(angle) * Math.min(145, height * 0.3) : 0);
      return { ...graph.nodes.find((n) => n.id === id), ax: x, ay: y, x, y, r: i ? 7 : 12 };
    });
    return { nodes, links: links.map(({ edge }) => ({ ...edge })), domains: [] };
  }
  const domains = graph.domains.filter((d) => !focus || d.label === focus);
  const domainIds = new Set(domains.map((d) => d.id));
  const cx = width / 2,
    cy = height / 2;
  const rx = Math.max(110, width * 0.3),
    ry = Math.max(80, height * 0.28);
  const anchors = new Map();
  domains.forEach((domain, i) => {
    const angle = (i / Math.max(1, domains.length)) * Math.PI * 2 - Math.PI / 2;
    const single = domains.length === 1;
    anchors.set(domain.id, {
      x: single ? cx : cx + Math.cos(angle) * rx,
      y: single ? cy : cy + Math.sin(angle) * ry,
    });
  });
  const nodes = [];
  let seed = 0;
  for (const node of graph.nodes) {
    if (node.kind === 'domain' ? !domainIds.has(node.id) : !domainIds.has(node.domainId)) continue;
    const anchor = anchors.get(node.kind === 'domain' ? node.id : node.domainId) || {
      x: cx,
      y: cy,
    };
    seed += 1;
    const spread = node.kind === 'domain' ? 0 : 14 + (seed % 5) * 7;
    const turn = seed * 2.39996;
    const ax = anchor.x + Math.cos(turn) * spread;
    const ay = anchor.y + Math.sin(turn) * spread;
    nodes.push({
      ...node,
      ax: node.kind === 'domain' ? ax : anchor.x,
      ay: node.kind === 'domain' ? ay : anchor.y,
      x: ax,
      y: ay,
      // 领域节点是地图上的固定站点，避免被跨领域连线拖走。
      ...(node.kind === 'domain' ? { fx: ax, fy: ay } : {}),
      r: node.kind === 'domain' ? 17 : 3.6 + Math.min(6.4, Math.sqrt(node.cards.length) * 2.4),
    });
  }
  const visible = new Set(nodes.map((n) => n.id));
  const links = graph.edges
    .filter((e) => visible.has(e.source) && visible.has(e.target))
    .map((e) => ({ ...e }));
  return { nodes, links, domains };
}

export function KnowledgeGraph(props) {
  const [map, setMap] = useState(!!props.entry);
  const [entry, setEntry] = useState(props.entry);
  const [mapVersion, setMapVersion] = useState(0);
  function enter(topic, card) {
    setEntry(topic ? { topic } : null);
    setMap(true);
    setMapVersion((v) => v + 1);
    if (card) props.openCard(card.id);
    else props.closeDetail();
  }
  return (
    <>
      <div className="study-tools graph-switch">
        <Button
          aria-pressed={!map}
          onClick={() => {
            props.closeDetail();
            setMap(false);
          }}
        >
          我的难点
        </Button>
        <Button aria-pressed={map} onClick={() => enter(null)}>
          全局知识地图
        </Button>
      </div>
      {map ? (
        <GraphMap key={mapVersion} {...props} entry={entry} />
      ) : (
        <PersonalReview
          groups={props.data.graph.personal}
          cards={props.data.cards}
          openRecord={(card) => enter(card.topics[0], card)}
          openTopic={(topic) => enter(topic)}
        />
      )}
    </>
  );
}

function GraphMap({
  entry,
  projectId,
  data,
  openCard,
  openDoc,
  detail,
  closeDetail,
  openMessage,
  writing,
  onEdit,
  onError,
  refresh,
}) {
  const graph = data.graph;
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const viewRef = useRef({ nodes: [], links: [], domains: [], color: new Map() });
  const camera = useRef({ x: 0, y: 0, k: 1 });
  const stateRef = useRef({ hover: null, selected: null, search: '' });
  const simRef = useRef(null);
  const dragRef = useRef(null);
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const [size, setSize] = useState({ w: 760, h: 520 });
  const [focus, setFocus] = useState(null);
  const [selected, setSelected] = useState(entry?.topic || null);
  const [hover, setHover] = useState(null);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [source, setSource] = useState('');

  const domains = graph.domains || [];
  const color = useMemo(() => {
    const map = new Map();
    domains.forEach((d, i) => map.set(d.label, PALETTE[i % PALETTE.length]));
    map.set(UNGROUPED, '#8b9188');
    return map;
  }, [domains]);
  const nodesById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const cardsById = useMemo(() => new Map(data.cards.map((c) => [c.id, c])), [data.cards]);
  const selectedTopic = nodesById.get(selected)?.kind === 'topic' ? selected : null;

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0)
        setSize((current) =>
          Math.abs(current.w - width) < 2 && Math.abs(current.h - height) < 2
            ? current
            : { w: width, h: height },
        );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = size;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { nodes, links, color: tint } = viewRef.current;
    const { k, x: px, y: py } = camera.current;
    const { hover: hovered, selected: chosen, search: query } = stateRef.current;
    const active = hovered || chosen;
    const activeNode = active ? nodes.find((n) => n.id === active) : null;
    const activeSet = active
      ? new Set([
          active,
          ...(activeNode?.kind === 'domain'
            ? nodes.filter((n) => n.domainId === active).map((n) => n.id)
            : neighborsOf(graphRef.current, active).map((link) => link.other)),
        ])
      : null;
    const needle = query.trim().toLowerCase();
    // 悬停只做轻度聚焦，选中才明显压暗其他节点。
    const dim = chosen ? 0.16 : 0.4;
    const lit = (id) => {
      if (needle) return (nodesById.get(id)?.label || '').toLowerCase().includes(needle);
      return activeSet ? activeSet.has(id) : true;
    };
    const screen = (node) => [node.x * k + px, node.y * k + py];

    // 领域底盘：归属用光晕表达，层级本身不画连线。
    for (const node of nodes) {
      if (node.kind !== 'domain') continue;
      const members = nodes.filter((n) => n.kind === 'topic' && n.domainId === node.id);
      const extent = members.length
        ? Math.max(...members.map((m) => Math.hypot(m.x - node.x, m.y - node.y)))
        : 26;
      const [cx, cy] = screen(node);
      const radius = clamp((extent + 18) * k, 30, 400);
      const base = tint.get(node.label) || PALETTE[0];
      const gradient = ctx.createRadialGradient(cx, cy, radius * 0.1, cx, cy, radius);
      gradient.addColorStop(0, base + '1a');
      gradient.addColorStop(0.75, base + '0c');
      gradient.addColorStop(1, base + '00');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = base + '2e';
      ctx.setLineDash([3, 5]);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '600 13px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(252,253,250,0.9)';
      ctx.strokeText(node.label, cx, cy - radius - 4);
      ctx.fillStyle = base;
      ctx.fillText(node.label, cx, cy - radius - 4);
    }

    // 连线：同领域实线，跨领域虚线。
    for (const link of links) {
      const { source: a, target: b } = link;
      const strong = activeSet ? activeSet.has(a.id) && activeSet.has(b.id) : false;
      const alpha = needle || activeSet ? (strong ? 0.8 : chosen ? 0.05 : 0.16) : 0.26;
      const same = a.domainId === b.domainId;
      const [x1, y1] = screen(a);
      const [x2, y2] = screen(b);
      ctx.strokeStyle = strong ? tint.get(a.domain) || PALETTE[0] : '#a9b5ab';
      ctx.globalAlpha = alpha;
      ctx.lineWidth = strong ? 1.6 : 0.8;
      ctx.setLineDash(same ? [] : [4, 4]);
      const mx = (x1 + x2) / 2 - (y2 - y1) * 0.06,
        my = (y1 + y2) / 2 + (x2 - x1) * 0.06;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo(mx, my, x2, y2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);

    const placed = [];
    for (const node of nodes) {
      const [cx, cy] = screen(node);
      if (cx < -70 || cy < -70 || cx > w + 70 || cy > h + 70) continue;
      const base = tint.get(node.domain) || PALETTE[0];
      ctx.globalAlpha = lit(node.id) ? 1 : dim;
      const radius =
        node.kind === 'domain' ? node.r * clamp(k, 0.9, 1.5) : clamp(node.r * k, 2, 14);
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      if (node.kind === 'domain') {
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = base;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = base;
        ctx.font = '600 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(node.topics.length), cx, cy);
      } else {
        ctx.fillStyle = base;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        if (node.id === chosen || node.id === hovered) {
          ctx.beginPath();
          ctx.arc(cx, cy, radius + 4, 0, Math.PI * 2);
          ctx.strokeStyle = base;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
      }
      const showLabel =
        node.kind === 'topic' &&
        (k > 1.25 ||
          node.id === chosen ||
          node.id === hovered ||
          (activeSet && activeSet.has(node.id)) ||
          (needle && lit(node.id)));
      if (showLabel) {
        ctx.font = `${node.id === chosen ? '600 ' : ''}11px system-ui, -apple-system, sans-serif`;
        const text = node.label.length > 16 ? node.label.slice(0, 15) + '…' : node.label;
        const width = ctx.measureText(text).width;
        const top = cy + radius + 3;
        const box = [cx - width / 2 - 2, top - 1, width + 4, 13];
        const pinned = node.id === chosen || node.id === hovered;
        const clash = placed.some(
          (p) =>
            box[0] < p[0] + p[2] &&
            p[0] < box[0] + box[2] &&
            box[1] < p[1] + p[3] &&
            p[1] < box[1] + box[3],
        );
        if (clash && !pinned) {
          ctx.globalAlpha = 1;
          continue;
        }
        placed.push(box);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(255,255,255,0.92)';
        ctx.strokeText(text, cx, top);
        ctx.fillStyle = node.id === chosen ? '#22301f' : '#41504a';
        ctx.fillText(text, cx, top);
      }
      ctx.globalAlpha = 1;
    }

    if (!nodes.length) {
      ctx.fillStyle = '#7a857e';
      ctx.font = '13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('记录错题或导入资料后，这里会长出项目的知识地图。', w / 2, h / 2);
    }
  }, [nodesById, size]);

  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    stateRef.current = { hover, selected, search };
    drawRef.current();
  }, [hover, selected, search, draw]);

  const fit = useCallback(() => {
    const nodes = viewRef.current.nodes;
    if (!nodes.length) return;
    const xs = nodes.map((n) => n.x),
      ys = nodes.map((n) => n.y);
    const minX = Math.min(...xs) - 72,
      maxX = Math.max(...xs) + 72;
    const minY = Math.min(...ys) - 96,
      maxY = Math.max(...ys) + 56;
    const k = clamp(Math.min(size.w / (maxX - minX), size.h / (maxY - minY)), 0.55, 1.9);
    camera.current = {
      k,
      x: size.w / 2 - ((minX + maxX) / 2) * k,
      y: size.h / 2 - ((minY + maxY) / 2) * k,
    };
    drawRef.current();
  }, [size.w, size.h]);

  useEffect(() => {
    const layout = buildLayout(graph, size.w, size.h, focus, selectedTopic);
    viewRef.current = { ...layout, color };
    camera.current = { x: 0, y: 0, k: 1 };
    simRef.current?.stop();
    if (!layout.nodes.length) {
      drawRef.current();
      return;
    }
    const same = (link) => link.source.domainId === link.target.domainId;
    // 只留一个领域时把云团摊开，标签才有地方放。
    const single = layout.domains.length === 1;
    const sim = forceSimulation(layout.nodes)
      .force(
        'link',
        forceLink(layout.links)
          .id((d) => d.id)
          .distance((link) => (selectedTopic ? 145 : same(link) ? (single ? 86 : 32) : 230))
          .strength((link) => (selectedTopic ? 0.08 : same(link) ? (single ? 0.28 : 0.45) : 0.03)),
      )
      .force(
        'charge',
        forceManyBody()
          .strength((d) => (d.kind === 'domain' ? 0 : -26))
          .distanceMax(520),
      )
      .force('collide', forceCollide((d) => d.r + 5).iterations(2))
      .force(
        'x',
        forceX((d) => d.ax).strength((d) => (d.kind === 'domain' ? 0.5 : 0.07)),
      )
      .force(
        'y',
        forceY((d) => d.ay).strength((d) => (d.kind === 'domain' ? 0.5 : 0.08)),
      )
      .alpha(1)
      .alphaDecay(0.035)
      .on('tick', () => drawRef.current());
    // 先跑完初始布局再取景，避免打开时画面漂移两秒。
    sim.stop();
    for (let i = 0; i < 260; i++) sim.tick();
    simRef.current = sim;
    fit();
    return () => sim.stop();
  }, [graph, focus, selectedTopic, size.w, size.h, color, fit]);

  const pick = useCallback((event) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const { k, x, y } = camera.current;
    const wx = (event.clientX - rect.left - x) / k;
    const wy = (event.clientY - rect.top - y) / k;
    let best = null;
    for (const node of viewRef.current.nodes) {
      if (Math.hypot(node.x - wx, node.y - wy) <= Math.max(node.r, 7) + 6)
        if (!best || node.kind === 'domain') best = node;
    }
    return best;
  }, []);

  const selectNode = useCallback(
    (node) => {
      if (!node) return;
      setSelected(node.id);
      if (node.kind === 'domain') setFocus(node.label);
      closeDetail?.();
    },
    [closeDetail],
  );

  function onPointerDown(event) {
    const node = pick(event);
    dragRef.current = { node, moved: 0, lx: event.clientX, ly: event.clientY };
    if (node) {
      node.fx = node.x;
      node.fy = node.y;
      simRef.current?.alphaTarget(0.12).restart();
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event) {
    const drag = dragRef.current;
    if (drag) {
      drag.moved += Math.abs(event.clientX - drag.lx) + Math.abs(event.clientY - drag.ly);
      if (drag.node) {
        const rect = canvasRef.current.getBoundingClientRect();
        drag.node.fx = (event.clientX - rect.left - camera.current.x) / camera.current.k;
        drag.node.fy = (event.clientY - rect.top - camera.current.y) / camera.current.k;
        simRef.current?.alpha(0.25).restart();
      } else if (drag.moved > 2) {
        camera.current.x += event.clientX - drag.lx;
        camera.current.y += event.clientY - drag.ly;
        drawRef.current();
      }
      drag.lx = event.clientX;
      drag.ly = event.clientY;
      return;
    }
    const node = pick(event);
    if ((node?.id || null) !== hover) setHover(node?.id || null);
    if (canvasRef.current) canvasRef.current.style.cursor = node ? 'pointer' : 'grab';
  }

  function onPointerUp() {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.node) {
      drag.node.fx = null;
      drag.node.fy = null;
      simRef.current?.alphaTarget(0);
      if (drag.moved < 6) selectNode(drag.node);
    }
  }

  const onWheel = useCallback((event) => {
    event.preventDefault();
    const rect = canvasRef.current.getBoundingClientRect();
    const mx = event.clientX - rect.left,
      my = event.clientY - rect.top;
    const before = camera.current;
    const k = clamp(before.k * Math.exp(-event.deltaY * 0.0015), 0.55, 4.5);
    camera.current = {
      k,
      x: mx - ((mx - before.x) * k) / before.k,
      y: my - ((my - before.y) * k) / before.k,
    };
    drawRef.current();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [onWheel]);

  const selectedNode = selected ? nodesById.get(selected) : null;
  const linked = selected && selectedNode?.kind === 'topic' ? neighborsOf(graph, selected) : [];

  async function run(action, args, message) {
    setBusy(action);
    setNotice('');
    try {
      const out = await window.yanstudy.command(action, { projectId, ...args });
      setNotice(message(out));
      await refresh();
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy('');
    }
  }

  const topics = graph.nodes.filter((n) => n.kind === 'topic');

  return (
    <>
      <div className="study-tools">
        <Button
          disabled={!!busy}
          onClick={() =>
            run(
              'studyRelate',
              {},
              (out) => `新增 ${out.added} 组关联，补全 ${out.explained} 条旧关联理由。`,
            )
          }
        >
          {busy === 'studyRelate' ? '正在补充…' : '用当前模型补充考点关联'}
        </Button>
        <select
          aria-label="归纳资料考点的文件"
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setNotice('');
          }}
        >
          <option value="">选择要归纳的资料</option>
          {data.documents.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <Button
          disabled={!!busy || !source}
          onClick={() => run('studyIndexTopics', { id: source }, () => '资料考点已更新。')}
        >
          {busy === 'studyIndexTopics' ? '正在提取…' : '提取资料考点'}
        </Button>
        <Button
          onClick={async () => {
            try {
              const { added, errors } = await window.yanstudy.import({ projectId });
              if (added.length) setSource(added[0]);
              setNotice(errors.join('\n'));
              await refresh();
            } catch (e) {
              setNotice(e.message);
            }
          }}
        >
          添加资料
        </Button>
        <input
          aria-label="查找知识点"
          placeholder="高亮知识点"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {(focus || selected) && (
          <Button
            onClick={() => {
              setFocus(null);
              setSelected(null);
              closeDetail?.();
            }}
          >
            回到全局
          </Button>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      <div
        className={'graph-shell' + (selectedTopic ? ' topic-focus' : '')}
        aria-label="知识点关系图"
        role="group"
      >
        <div className="graph-canvas" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            style={{ width: size.w, height: size.h }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={() => {
              dragRef.current = null;
              setHover(null);
            }}
            onDoubleClick={(event) => {
              const node = pick(event);
              if (node) selectNode(node);
            }}
          />
          <div className="graph-legend">
            <span>
              <i className="line solid" /> 同领域
            </span>
            <span>
              <i className="line dashed" /> 跨领域
            </span>
            <span className="help">滚轮缩放 · 拖拽移动 · 双击领域进入</span>
          </div>
        </div>
        <aside className="graph-panel">
          {detail ? (
            <>
              <div className="study-tools">
                <Button onClick={() => closeDetail?.()}>返回图谱</Button>
              </div>
              <RecordDetail
                detail={detail}
                openCard={openCard}
                openDoc={openDoc}
                openMessage={openMessage}
                writing={writing}
                onEdit={onEdit}
                onError={onError}
              />
            </>
          ) : selectedNode ? (
            <>
              <small>{selectedNode.kind === 'domain' ? '领域' : '考点'}</small>
              <h2>{selectedNode.label}</h2>
              <p className="help">
                {selectedNode.kind === 'domain'
                  ? `${selectedNode.topics.length} 个考点 · ${selectedNode.cards.length} 条记录 · ${selectedNode.documents.length} 份资料`
                  : `${selectedNode.domain} · ${selectedNode.cards.length} 条记录 · ${linked.length} 个关联考点`}
              </p>
              {selectedNode.kind === 'domain' ? (
                <>
                  <h3>本领域考点</h3>
                  {selectedNode.topics.map((label) => {
                    const node = nodesById.get(label);
                    return (
                      <button key={label} className="study-row" onClick={() => setSelected(label)}>
                        {label}
                        <small>{node?.cards.length || 0} 条</small>
                      </button>
                    );
                  })}
                </>
              ) : (
                <TopicReview
                  node={selectedNode}
                  links={linked}
                  cards={cardsById}
                  documents={data.documents}
                  saved={entry}
                  select={setSelected}
                  openCard={openCard}
                  openDoc={openDoc}
                />
              )}
            </>
          ) : (
            <>
              <h2>项目知识地图</h2>
              <p className="help">
                {graph.stats.domains} 个领域、{graph.stats.topics} 个考点、{graph.stats.links}{' '}
                条关联。点击领域进入，点击考点查看记录；点开题目后可直接回到原消息或资料片段。
              </p>
              <h3>领域</h3>
              {domains.map((domain) => (
                <button
                  key={domain.id}
                  className="study-row"
                  onClick={() => {
                    setSelected(domain.id);
                    setFocus(domain.label);
                  }}
                >
                  {domain.label}
                  <small>
                    {domain.topics} 考点 · {domain.cards} 记录
                  </small>
                </button>
              ))}
            </>
          )}
          <ul className="sr-only" aria-label="知识点清单">
            {topics.map((n) => (
              <li key={n.id}>{n.label}</li>
            ))}
          </ul>
        </aside>
      </div>
    </>
  );
}
