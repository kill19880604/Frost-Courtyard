/**
 * Pure F6 command search filter (supports Chinese substring & multi-token keywords + scope filtering).
 */
export function filterCommands(commands, query = '', currentScope = 'chat') {
  const q = String(query || '').trim().toLocaleLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  return commands.filter(cmd => {
    if (Array.isArray(cmd.scopes) && cmd.scopes.length && !cmd.scopes.includes(currentScope)) return false;
    if (!tokens.length) return !cmd.searchOnly;
    const hay = [cmd.title, cmd.hint || '', ...(cmd.keywords || [])].join(' ').toLocaleLowerCase();
    return tokens.every(tok => hay.includes(tok));
  });
}
