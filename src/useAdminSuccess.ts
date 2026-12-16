import { onScopeDispose, ref } from 'vue';

export function useAdminSuccess() {
  const message = ref('');
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clear() {
    clearTimeout(timer);
    timer = undefined;
    message.value = '';
  }

  function show(text: string) {
    clear();
    message.value = text;
    timer = setTimeout(clear, 5000);
  }

  onScopeDispose(clear);
  return { message, show, clear };
}
