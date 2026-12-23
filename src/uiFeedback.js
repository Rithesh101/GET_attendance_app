export function getScopedFeedback(message, currentScope) {
  return message?.text && message.scope === currentScope ? message : null;
}
