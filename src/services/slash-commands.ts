export interface SlashCommandSpec {
  name: string;
  aliases?: string[];
  usage: string;
  description: string;
  needsArg: boolean;
}

export const SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  {
    name: 'find',
    aliases: ['search'],
    usage: '/find [关键词]',
    description: '搜索当前对话内容',
    needsArg: true,
  },
  {
    name: 'jump',
    aliases: ['goto', 'f'],
    usage: '/jump <楼层|top|bottom>',
    description: '跳转到指定楼层',
    needsArg: true,
  },
  {
    name: 'hide',
    usage: '/hide <楼层或范围>',
    description: '隐藏楼层（如 4、1-15）',
    needsArg: true,
  },
  {
    name: 'unhide',
    usage: '/unhide <楼层|all>',
    description: '恢复隐藏楼层进上下文',
    needsArg: true,
  },
  {
    name: 'delete',
    aliases: ['del'],
    usage: '/delete <楼层|last [N]>',
    description: '删除指定楼层或最后 N 楼',
    needsArg: true,
  },
  {
    name: 'summary',
    usage: '/summary',
    description: '打开按楼层总结',
    needsArg: false,
  },
  {
    name: 'book',
    usage: '/book',
    description: '打开当前会话记忆书',
    needsArg: false,
  },
  {
    name: 'help',
    aliases: ['?'],
    usage: '/help',
    description: '查看全部斜杠命令说明',
    needsArg: false,
  },
];

export function matchSlashCommands(draft: string): SlashCommandSpec[] {
  const trimmedStart = draft.trimStart();
  if (!trimmedStart.startsWith('/')) return [];
  // Once user enters whitespace or newline after command token, hide autocomplete
  if (/[\s\r\n]/.test(trimmedStart)) return [];
  const token = trimmedStart.slice(1).toLowerCase();
  if (!token) return [...SLASH_COMMANDS];
  return SLASH_COMMANDS.filter(cmd =>
    cmd.name.startsWith(token) || (cmd.aliases?.some(alias => alias.startsWith(token)) ?? false)
  );
}

export function formatSlashHelpText(): string {
  return '可用系统命令：' + SLASH_COMMANDS.map(cmd => `${cmd.usage}（${cmd.description}）`).join('、');
}

export function parseFloorTargets(
  spec: string,
  total: number,
  options: { allowAll?: boolean; allowLast?: boolean; exampleCmd?: string } = {}
): number[] {
  const cmdName = options.exampleCmd ?? '/hide';
  const trimmed = spec.trim();
  if (!trimmed) {
    const extra = options.allowLast ? ` 或 ${cmdName} last 2` : '';
    throw Error(`请指定楼层号或范围，例如：${cmdName} 4、${cmdName} 1-15${extra}`);
  }
  if (total <= 0) {
    throw Error('当前会话尚无消息');
  }
  const lower = trimmed.toLowerCase();
  if (options.allowAll && lower === 'all') {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  if (options.allowLast) {
    const lastMatch = lower.match(/^(?:last|末楼|最后)(?:\s+(\d+))?$/);
    if (lastMatch) {
      const count = lastMatch[1] ? Number(lastMatch[1]) : 1;
      if (!Number.isInteger(count) || count <= 0) {
        throw Error(`无效的删除条数：${trimmed}`);
      }
      const clamped = Math.min(total, count);
      const start = total - clamped + 1;
      return Array.from({ length: clamped }, (_, i) => start + i);
    }
  }
  const set = new Set<number>();
  for (const token of trimmed.split(/[,，\s]+/).filter(Boolean)) {
    const rangeMatch = token.match(/^(\d+)\s*[-~—至]\s*(\d+)$/);
    if (rangeMatch) {
      const start = Math.max(1, Number(rangeMatch[1]));
      const end = Math.min(total, Number(rangeMatch[2]));
      if (start > end) {
        throw Error(`楼层范围无效：${token}（当前共 ${total} 楼）`);
      }
      for (let f = start; f <= end; f++) set.add(f);
    } else if (/^\d+$/.test(token)) {
      const f = Math.max(1, Number(token));
      if (f > total) {
        throw Error(`第 ${f} 楼超出范围（当前共 ${total} 楼）`);
      }
      set.add(f);
    } else {
      throw Error(`无法识别的楼层参数：${token}`);
    }
  }
  return [...set].sort((a, b) => a - b);
}

export function formatFloorSelectionLabel(floors: number[]): string {
  if (floors.length === 0) return '';
  if (floors.length === 1) return `第 ${floors[0]} 楼`;
  const contiguous = floors.every((f, idx) => idx === 0 || f === floors[idx - 1] + 1);
  if (contiguous && floors.length > 2) {
    return `第 ${floors[0]}—${floors[floors.length - 1]} 楼（共 ${floors.length} 楼）`;
  }
  if (floors.length > 4) {
    return `第 ${floors[0]}…${floors[floors.length - 1]} 楼（共 ${floors.length} 楼）`;
  }
  return `第 ${floors.join('、')} 楼`;
}
