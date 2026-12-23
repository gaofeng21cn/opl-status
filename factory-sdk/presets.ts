import { DEMO_BASE_SNAPSHOT } from './fallbackSnapshot.ts';
import type { PresetId, RawDashboardSnapshot } from './types.ts';

export interface ScenePreset {
  id: PresetId;
  label: string;
  description: string;
  defaultLoad: number | null;
  buildSnapshot: () => RawDashboardSnapshot;
}

function cloneBase(): RawDashboardSnapshot {
  return JSON.parse(JSON.stringify(DEMO_BASE_SNAPSHOT)) as RawDashboardSnapshot;
}

export const SCENE_PRESETS: ScenePreset[] = [
  {
    id: 'live',
    label: '实况',
    description: '实时读取当前空间状态快照',
    defaultLoad: null,
    buildSnapshot: () => cloneBase(),
  },
  {
    id: 'full_sprint',
    label: '全线满载',
    description: '模拟 8 个环节全线协同高速运转',
    defaultLoad: null,
    buildSnapshot: () => {
      const s = cloneBase();
      s.generated_at = new Date().toISOString();
      s.queue_depth.vault_pending = 12;
      s.conservation_check.vault_pending_count = 12;
      s.preprod = {
        research: { ...s.preprod?.research, active_count: 3, queued_count: 6, blocked_count: 0 },
        script: { ...s.preprod?.script, active_count: 4, queued_count: 8, compliance_blocked: 0 },
        assets: { ...s.preprod?.assets, active_count: 3, queued_count: 5, blocked_count: 0 },
      };
      s.nodes = s.nodes.map((n) => ({
        ...n,
        status: 'online',
        slots: {
          ...n.slots,
          tts_ok: true,
          tts_busy: n.slots?.tts_total ?? 1,
          render_ok: true,
          render_busy: n.slots?.render_total ?? 2,
        },
      }));
      s.throughput.live_publish = {
        ...s.throughput.live_publish,
        rate_per_hour: 124.0,
        median_sec_per_item: 29.0,
        eta_hours: 0.6,
        is_actively_syncing: true,
      };
      return s;
    },
  },
  {
    id: 'render_bottleneck',
    label: '渲染拥堵',
    description: '模拟第 6 步高负载排队（琥珀提醒）',
    defaultLoad: null,
    buildSnapshot: () => {
      const s = cloneBase();
      s.generated_at = new Date().toISOString();
      s.queue_depth.vault_pending = 28;
      s.conservation_check.vault_pending_count = 28;
      s.nodes = s.nodes.map((n) =>
        n.node_id === 'hub-node' || n.node_id === 'gpu-node-1'
          ? {
              ...n,
              status: 'online',
              slots: {
                ...n.slots,
                render_ok: true,
                render_busy: n.slots?.render_total ?? 2,
              },
            }
          : n,
      );
      s.bottlenecks = [
        {
          code: 'video_avg_slow',
          kind: 'performance',
          stage: 'video',
          stage_label: '画面渲染封装',
          level: 'warn',
          title: '画面渲染队列偏高（演示）',
          detail: '建议增配并行渲染节点以加快消化',
          metric_value: 109.6,
        },
      ];
      return s;
    },
  },
  {
    id: 'night_idle',
    label: '深夜休眠',
    description: '模拟全线收工安静待命',
    defaultLoad: 0,
    buildSnapshot: () => {
      const s = cloneBase();
      s.generated_at = new Date().toISOString();
      s.queue_depth.vault_pending = 0;
      s.conservation_check.vault_pending_count = 0;
      s.preprod = {
        research: { ...s.preprod?.research, active_count: 0, queued_count: 0 },
        script: { ...s.preprod?.script, active_count: 0, queued_count: 0 },
        assets: { ...s.preprod?.assets, active_count: 0, queued_count: 0 },
      };
      s.nodes = s.nodes.map((n) => ({
        ...n,
        status: n.node_id === 'hub-node' || n.node_id === 'pub-node' ? 'online' : 'sleeping',
        slots: { ...n.slots, tts_busy: 0, render_busy: 0 },
      }));
      s.throughput.live_publish = {
        ...s.throughput.live_publish,
        rate_per_hour: 0,
        median_sec_per_item: null,
        eta_hours: null,
        is_actively_syncing: false,
      };
      return s;
    },
  },
];
