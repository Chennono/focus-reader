// 全局单例：各模块在 main.js 里实例化后挂到这里，运行时互相访问。
import { t as __ } from '/js/i18n.js';
export const app = {
  viewer: null,
  focus: null,
  annots: null,
  selection: null,
  ai: null,
  sidebar: null,
  docs: null,
  doc: null, // 当前打开的文档 { id, title, path, zotero, originalBytes, ... }
  status: null, // /api/status 的结果
};

// Zotero 标注配色，保持与 Zotero 一致，方便双向同步
export const COLORS = [
  { hex: '#ffd400', name: __('黄') },
  { hex: '#5fb236', name: __('绿') },
  { hex: '#2ea8e5', name: __('蓝') },
  { hex: '#ff6666', name: __('红') },
  { hex: '#a28ae5', name: __('紫') },
  { hex: '#e56eee', name: __('品红') },
  { hex: '#f19837', name: __('橙') },
  { hex: '#aaaaaa', name: __('灰') },
];
