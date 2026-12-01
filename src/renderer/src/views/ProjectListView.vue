<script setup lang="ts">
import { useProjectStore } from '../stores/project.store'
import { useNotificationStore } from '../stores/notification.store'
import { useRouter } from 'vue-router'
import { ref, inject, watch, computed, onMounted, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import draggable from 'vuedraggable'
import ProjectBackupDialog from '../components/project/ProjectBackupDialog.vue'

const { t, locale } = useI18n()
const store = useProjectStore()
const notify = useNotificationStore()
const router = useRouter()

const backupDialog = ref<{
  mode: 'export' | 'import'
  project?: { id: string; name: string }
} | null>(null)

const showForm = ref(false)
const showArchived = ref(false)

onMounted(() => {
  store.fetchArchivedProjects()
})

function reload() {
  store.fetchProjects()
  store.fetchArchivedProjects()
}

const createProjectTrigger = inject<Ref<number>>('createProjectTrigger')
if (createProjectTrigger) {
  watch(createProjectTrigger, () => {
    openCreateForm()
  })
}
const editingProject = ref<{ id?: string; name: string; description: string }>({
  name: '',
  description: ''
})

function openCreateForm() {
  editingProject.value = { name: '', description: '' }
  showForm.value = true
}

function openEditForm(project: (typeof store.projects)[0]) {
  editingProject.value = {
    id: project.id,
    name: project.name,
    description: project.description || ''
  }
  showForm.value = true
}

async function saveProject() {
  if (!editingProject.value.name.trim()) return

  if (editingProject.value.id) {
    const result = await store.updateProject(editingProject.value.id, {
      name: editingProject.value.name,
      description: editingProject.value.description
    })
    if (result.success) notify.success(t('project.toast.updated'))
  } else {
    const result = await store.createProject({
      name: editingProject.value.name,
      description: editingProject.value.description
    })
    if (result.success) notify.success(t('project.toast.created'))
  }
  showForm.value = false
}

async function confirmArchive(project: (typeof store.projects)[0]) {
  if (!confirm(t('project.archiveConfirm', { name: project.name }))) return
  const result = await store.archiveProject(project.id)
  if (result.success) notify.success(t('project.toast.archived'))
  else notify.error(result.error || t('common.error'))
}

async function restore(project: (typeof store.archivedProjects)[0]) {
  const result = await store.restoreProject(project.id)
  if (result.success) notify.success(t('project.toast.restored'))
  else notify.error(result.error || t('common.error'))
}

// The only destructive path in the UI — it takes the credentials with it.
async function confirmDelete(project: (typeof store.archivedProjects)[0]) {
  if (!confirm(t('project.deleteConfirm', { name: project.name }))) return
  const result = await store.deleteProject(project.id)
  if (result.success) notify.success(t('project.toast.deleted'))
  else notify.error(result.error || t('common.error'))
}

function formatArchivedAt(value?: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  // Follow the app's locale, not the OS's — a zh-TW UI showing 8/26/2026 reads
  // like it came from somewhere else.
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(locale.value)
}

function goToProject(project: (typeof store.projects)[0]) {
  store.setCurrentProject(project)
  router.push(`/projects/${project.id}`)
}

const draggableList = computed({
  get: () => store.projects,
  set: (val) => {
    store.projects = val
  }
})

function onDragEnd() {
  const orderedIds = store.projects.map((p) => p.id)
  store.reorderProjects(orderedIds)
}
</script>

<template>
  <div class="mx-auto max-w-4xl p-8">
    <div class="titlebar-drag h-8" />

    <div class="mb-6 flex items-center justify-between">
      <h2 class="text-2xl font-bold text-gray-100">{{ t('project.list.title') }}</h2>
      <div class="flex gap-3">
        <button
          class="border-divider rounded-lg border px-4 py-2 text-sm text-gray-300 hover:bg-blue-600/15"
          @click="backupDialog = { mode: 'import' }"
        >
          {{ t('backup.importTitle') }}
        </button>
        <button
          class="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white transition-colors hover:bg-blue-700"
          @click="openCreateForm"
        >
          + {{ t('project.create') }}
        </button>
      </div>
    </div>

    <!-- Load failure: shown instead of letting an empty list imply "no projects" -->
    <div
      v-if="store.loadError"
      class="mb-4 flex items-center gap-3 rounded-lg border border-red-900/50 bg-red-950/30 px-4 py-3"
    >
      <p class="min-w-0 flex-1 text-sm text-red-300">
        {{ t('project.list.loadFail') }}
        <span class="text-red-400/70">{{ store.loadError }}</span>
      </p>
      <button
        class="shrink-0 rounded-md border border-red-800 px-3 py-1 text-xs text-red-200 transition-colors hover:bg-red-900/40"
        @click="reload"
      >
        {{ t('common.reload') }}
      </button>
    </div>

    <ProjectBackupDialog
      v-if="backupDialog"
      :mode="backupDialog.mode"
      :project="backupDialog.project"
      @close="backupDialog = null"
      @imported="reload"
    />

    <!-- Project Form Modal -->
    <div v-if="showForm" class="fixed inset-0 z-40 flex items-center justify-center bg-black/60">
      <div class="border-divider bg-card w-full max-w-md rounded-xl border p-6 shadow-xl">
        <h3 class="mb-4 text-lg font-semibold text-gray-100">
          {{ editingProject.id ? t('project.edit') : t('project.create') }}
        </h3>
        <div class="space-y-4">
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-400">{{
              t('project.form.name')
            }}</label>
            <input
              v-model="editingProject.name"
              type="text"
              class="border-divider-strong bg-deep w-full rounded-lg border px-3 py-2 text-sm text-gray-200 placeholder-gray-500 focus:ring-2 focus:ring-blue-500 focus:outline-none"
              :placeholder="t('project.form.namePlaceholder')"
              @keyup.enter="saveProject"
            />
          </div>
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-400">{{
              t('project.form.description')
            }}</label>
            <textarea
              v-model="editingProject.description"
              class="border-divider-strong bg-deep w-full rounded-lg border px-3 py-2 text-sm text-gray-200 placeholder-gray-500 focus:ring-2 focus:ring-blue-500 focus:outline-none"
              rows="3"
              :placeholder="t('project.form.descPlaceholder')"
            />
          </div>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button
            class="hover:bg-divider rounded-lg px-4 py-2 text-sm text-gray-400 transition-colors"
            @click="showForm = false"
          >
            {{ t('common.cancel') }}
          </button>
          <button
            :disabled="!editingProject.name.trim()"
            class="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
            @click="saveProject"
          >
            {{ t('common.save') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Project Cards -->
    <draggable
      v-if="store.projects.length > 0"
      v-model="draggableList"
      item-key="id"
      handle=".drag-handle"
      ghost-class="opacity-30"
      animation="200"
      class="flex flex-col gap-2"
      @end="onDragEnd"
    >
      <template #item="{ element: project }">
        <div
          class="group border-divider bg-card hover:border-divider-strong flex cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 transition-colors"
          @click="goToProject(project)"
        >
          <span
            class="drag-handle shrink-0 cursor-grab text-gray-600 select-none hover:text-gray-400 active:cursor-grabbing"
            :title="t('project.list.dragHandle')"
            @click.stop
            >&#9776;</span
          >
          <h3 class="min-w-0 flex-1 truncate font-semibold text-gray-100">{{ project.name }}</h3>
          <p
            v-if="project.description"
            class="hidden max-w-[200px] truncate text-sm text-gray-400 md:block"
          >
            {{ project.description }}
          </p>
          <div class="flex shrink-0 gap-1.5">
            <span
              class="rounded-full px-2 py-0.5 text-xs"
              :class="
                project.has_apple ? 'bg-blue-600/20 text-blue-400' : 'bg-divider text-gray-500'
              "
            >
              Apple
            </span>
            <span
              class="rounded-full px-2 py-0.5 text-xs"
              :class="
                project.has_google ? 'bg-green-600/20 text-green-400' : 'bg-divider text-gray-500'
              "
            >
              Google
            </span>
          </div>
          <div class="flex shrink-0 gap-1" @click.stop>
            <button
              class="rounded-md px-2 py-1 text-xs text-gray-400 hover:bg-blue-600/15 hover:text-blue-400"
              @click="backupDialog = { mode: 'export', project }"
            >
              {{ t('backup.exportTitle') }}
            </button>
            <button
              class="rounded-md p-1.5 text-gray-500 transition-colors hover:bg-blue-600/15 hover:text-blue-400"
              :title="t('common.edit')"
              @click="openEditForm(project)"
            >
              &#9998;
            </button>
            <button
              class="rounded-md p-1.5 text-gray-500 transition-colors hover:bg-amber-600/15 hover:text-amber-400"
              :title="t('project.archive.action')"
              @click="confirmArchive(project)"
            >
              <!-- Archive box. Inline rather than a glyph because the box-shaped
                   Unicode characters are colour emoji, which clash with the
                   monochrome buttons next to it. -->
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="4" width="18" height="4" rx="1" />
                <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" />
                <path d="M10 12h4" />
              </svg>
            </button>
          </div>
        </div>
      </template>
    </draggable>

    <!-- Empty state -->
    <div v-else-if="!store.loading" class="py-20 text-center">
      <p class="mb-4 text-lg text-gray-500">{{ t('project.list.empty') }}</p>
      <!-- Without this the list looks like the data is gone rather than filed away. -->
      <p v-if="store.archivedProjects.length > 0" class="mb-4 text-sm text-gray-500">
        {{ t('project.archive.emptyHint', { count: store.archivedProjects.length }) }}
      </p>
      <button
        class="rounded-lg bg-blue-600 px-6 py-2 text-sm text-white transition-colors hover:bg-blue-700"
        @click="openCreateForm"
      >
        {{ t('project.list.firstProject') }}
      </button>
    </div>

    <!-- Archived -->
    <div v-if="store.archivedProjects.length > 0" class="border-divider mt-8 border-t pt-4">
      <button
        class="flex w-full items-center gap-2 text-sm text-gray-500 transition-colors hover:text-gray-300"
        @click="showArchived = !showArchived"
      >
        <!-- Full-size triangles: the ▾/▸ variants are Unicode's "small" forms and
             stay tiny no matter the font size. -->
        <span class="text-[10px]">{{ showArchived ? '▼' : '▶' }}</span>
        {{ t('project.archive.title') }} ({{ store.archivedProjects.length }})
      </button>

      <div v-if="showArchived" class="mt-3 flex flex-col gap-2">
        <div
          v-for="project in store.archivedProjects"
          :key="project.id"
          class="border-divider bg-card/50 flex items-center gap-3 rounded-lg border px-4 py-2.5"
        >
          <h3 class="min-w-0 flex-1 truncate text-gray-400">{{ project.name }}</h3>
          <p class="shrink-0 text-xs text-gray-600">
            {{ t('project.archive.archivedAt', { date: formatArchivedAt(project.archived_at) }) }}
          </p>
          <div class="flex shrink-0 gap-1">
            <button
              class="rounded-md px-2 py-1 text-xs text-gray-400 hover:bg-blue-600/15 hover:text-blue-400"
              @click="backupDialog = { mode: 'export', project }"
            >
              {{ t('backup.exportTitle') }}
            </button>
            <button
              class="rounded-md px-2 py-1 text-xs text-gray-400 transition-colors hover:bg-blue-600/15 hover:text-blue-400"
              @click="restore(project)"
            >
              {{ t('project.archive.restore') }}
            </button>
            <button
              class="rounded-md px-2 py-1 text-xs text-gray-500 transition-colors hover:bg-red-600/15 hover:text-red-400"
              @click="confirmDelete(project)"
            >
              {{ t('project.archive.delete') }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
