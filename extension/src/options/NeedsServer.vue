<script setup lang="ts">
/**
 * Stands in for settings the server holds while it cannot be asked. The page
 * used to say "No folders allowed yet" then, which was not true.
 */
import { connection } from "@/stores/connection";
import Icon from "@/pane/components/Icon.vue";
</script>

<template>
  <slot v-if="connection.state === 'online'" />
  <p v-else-if="connection.state === 'connecting'" class="sk-quiet">Asking the server…</p>
  <div v-else class="sk-callout">
    <Icon id="i-offline" />
    <span v-if="connection.state === 'unpaired'">This browser isn't paired with the server yet. Open the AI Skope pane to pair it.</span>
    <span v-else>These settings are kept by the server, which isn't reachable. <a href="#server">Check the server</a></span>
  </div>
</template>
