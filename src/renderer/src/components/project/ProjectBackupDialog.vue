<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNotificationStore } from '../../stores/notification.store'
import type { ProjectBackupPreview } from '../../../../preload/project-backup.types'

const props = defineProps<{ mode: 'export' | 'import'; project?: { id: string; name: string } }>()
const emit = defineEmits<{ close: []; imported: [] }>()
const { t } = useI18n()
const notify = useNotificationStore()
const dialog = ref<HTMLDialogElement>()
const password = ref('')
const confirmation = ref('')
const busy = ref(false)
const error = ref('')
const preview = ref<ProjectBackupPreview | null>(null)
const title = computed(() => t(`backup.${props.mode}Title`))
let alive = true
let previousFocus: HTMLElement | null = null

onMounted(() => {
  previousFocus = document.activeElement as HTMLElement | null
  dialog.value?.showModal()
})
onBeforeUnmount(() => {
  alive = false
  password.value = confirmation.value = ''
  preview.value = null
  void window.api.cancelProjectBackup().catch(() => {})
  dialog.value?.close()
  previousFocus?.focus()
})
function close() {
  if (!busy.value) emit('close')
}
async function submit() {
  if (busy.value) return
  error.value = ''
  if (!preview.value) {
    if ([...password.value].length < 12 || new TextEncoder().encode(password.value).length > 1024) {
      error.value = t('backup.passwordInvalid')
      return
    }
    if (
      props.mode === 'export' &&
      (!/[A-Z]/.test(password.value) || !/[0-9]/.test(password.value))
    ) {
      error.value = t('backup.passwordComplexity')
      return
    }
    if (props.mode === 'export' && password.value !== confirmation.value) {
      error.value = t('backup.passwordMismatch')
      return
    }
  }
  busy.value = true
  try {
    if (props.mode === 'export') {
      if (!props.project) throw new Error('Missing project')
      const request = window.api.exportProjectBackup(props.project.id, password.value)
      password.value = confirmation.value = ''
      const result = await request
      if (!alive) return
      if (!result.success) error.value = result.error
      else if (result.data) {
        notify.success(t('backup.exported'))
        emit('close')
      }
    } else if (!preview.value) {
      const request = window.api.previewProjectBackup(password.value)
      password.value = ''
      const result = await request
      if (!alive) return
      if (!result.success) error.value = result.error
      else preview.value = result.data
    } else {
      const result = await window.api.importProjectBackup(preview.value.token)
      if (!alive) return
      // Tokens are single-use; retry from file selection after any failure.
      preview.value = null
      if (!result.success) error.value = result.error
      else {
        notify.success(t('backup.imported', { name: result.data.name }))
        emit('imported')
        emit('close')
      }
    }
  } catch {
    if (alive) error.value = t('backup.failed')
  } finally {
    password.value = confirmation.value = ''
    busy.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="border-divider bg-card m-auto w-[calc(100%-2rem)] max-w-lg rounded-xl border p-6 text-gray-100 shadow-xl backdrop:bg-black/60"
      aria-labelledby="backup-title"
      :aria-busy="busy"
      @cancel.prevent="close"
    >
      <form class="space-y-4" @submit.prevent="submit">
        <h3 id="backup-title" class="text-lg font-semibold">{{ title }}</h3>
        <p v-if="project" class="text-sm break-words text-gray-300">{{ project.name }}</p>
        <p class="text-sm text-gray-400">{{ t('backup.scope') }}</p>
        <template v-if="!preview">
          <p class="rounded-lg bg-amber-950/30 p-3 text-sm text-amber-200">
            {{ t('backup.passwordHint') }}
          </p>
          <div>
            <label for="backup-password" class="mb-1 block text-sm text-gray-300">{{
              t('backup.password')
            }}</label>
            <input
              id="backup-password"
              v-model="password"
              type="password"
              :autocomplete="mode === 'export' ? 'new-password' : 'current-password'"
              aria-describedby="backup-password-rules"
              maxlength="1024"
              required
              autofocus
              :disabled="busy"
              class="border-divider bg-input w-full rounded-lg border px-3 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-50"
            />
          </div>
          <p id="backup-password-rules" class="text-sm text-gray-400">
            {{ t(mode === 'export' ? 'backup.exportPasswordRules' : 'backup.importPasswordRules') }}
          </p>
          <div v-if="mode === 'export'">
            <label for="backup-confirmation" class="mb-1 block text-sm text-gray-300">{{
              t('backup.confirmPassword')
            }}</label>
            <input
              id="backup-confirmation"
              v-model="confirmation"
              type="password"
              autocomplete="new-password"
              maxlength="1024"
              required
              :disabled="busy"
              class="border-divider bg-input w-full rounded-lg border px-3 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-50"
            />
          </div>
        </template>
        <section
          v-else
          class="border-divider space-y-3 rounded-lg border p-4"
          aria-labelledby="backup-preview-title"
        >
          <h4 id="backup-preview-title" class="font-medium">{{ t('backup.preview') }}</h4>
          <p class="font-medium break-words">{{ preview.name }}</p>
          <p
            v-if="preview.description"
            class="max-h-32 overflow-auto text-sm break-words whitespace-pre-wrap text-gray-400"
          >
            {{ preview.description }}
          </p>
          <p class="text-sm break-words">Apple App ID: {{ preview.appleAppId || '—' }}</p>
          <p class="text-sm break-words">Google Package: {{ preview.googlePackageName || '—' }}</p>
          <p class="text-sm">
            {{ t('backup.appleKey') }}：{{
              t(preview.hasAppleKey ? 'backup.included' : 'backup.absent')
            }}
          </p>
          <p class="text-sm">
            {{ t('backup.googleKey') }}：{{
              t(preview.hasGoogleKey ? 'backup.included' : 'backup.absent')
            }}
          </p>
          <template v-if="preview.includesProductCache">
            <p class="text-sm">
              {{ t('backup.appleProducts', { count: preview.appleProductCount }) }}
            </p>
            <p class="text-sm">
              {{ t('backup.googleProducts', { count: preview.googleProductCount }) }}
            </p>
            <p class="text-sm text-gray-400">{{ t('backup.cacheHint') }}</p>
          </template>
          <p v-else class="text-sm text-amber-200">{{ t('backup.legacyCacheHint') }}</p>
          <p class="text-sm text-blue-300">{{ t('backup.newProjectHint') }}</p>
        </section>
        <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
        <p v-if="busy" role="status" class="text-sm text-gray-400">{{ t('backup.working') }}</p>
        <div class="flex justify-end gap-3">
          <button
            type="button"
            :disabled="busy"
            class="rounded-lg px-4 py-2 text-sm text-gray-400 hover:text-gray-200 disabled:opacity-50"
            @click="close"
          >
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            :disabled="busy"
            class="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {{
              mode === 'export'
                ? t('backup.saveFile')
                : preview
                  ? t('backup.confirmImport')
                  : t('backup.selectFile')
            }}
          </button>
        </div>
      </form>
    </dialog>
  </Teleport>
</template>
