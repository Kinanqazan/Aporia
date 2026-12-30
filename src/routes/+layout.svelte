<script lang="ts">
	import '../app.css';
	import PageIcon from '$lib/components/PageIcon.svelte';
	import { onMount, setContext } from 'svelte';
	import { page } from '$app/stores';
	import { updated } from '$app/state';
	import { enhance } from '$app/forms';
	import { invalidateAll, goto, afterNavigate } from '$app/navigation';
	import { 
		Menu, 
		Search, 
		X,
		Plus, 
		Sun, 
		Moon, 
		Trash2, 
		Download, 
		ChevronRight,
		ChevronDown,
		Trash,
		RotateCcw,
		Edit3,
		Lock,
		FileDown,
		MoreHorizontal,
		Settings,
		FileUp,
		LogOut,
		Maximize2,
		Archive,
		Type,
		FileText,
		BookOpen,
		Palette,
		ArrowLeft,
		CheckSquare,
		Bell
	} from 'lucide-svelte';
	import type { SidebarPage } from '$lib/server/pages';
	import { parseExpandedSidebarState, serializeExpandedSidebarState } from '$lib/sidebar-state.js';
	import { sidebarGesture } from '$lib/sidebar-gesture.js';
	import { createSearchController } from '$lib/search-controller.js';
	import { pageLongPress } from '$lib/page-long-press.js';
	import { ICON_COLORS } from '$lib/icon-colors';
	import { createSidebarCreateNavigation } from '$lib/sidebar-create-navigation.js';

	// SvelteKit Props
	let { data, children } = $props();

	// App Layout States
	let isSidebarOpen = $state(true);
	let isDarkMode = $state(initialDarkMode());
	function initialEditorTextSize() {
		const pageId = $page.params.id;
		const size = pageId ? data.editorTextSizes?.[pageId] : undefined;
		return size === 14 || size === 16 || size === 18 || size === 20 ? size : 16;
	}
	let editorTextSize = $state(initialEditorTextSize());
	let isMobile = $state(false);
	let mobileViewportHeight = $state<number | null>(null);
	let mobileViewportTop = $state<number | null>(null);
	let isNativeAndroidApp = $state(false);
	let isTrashOpen = $state(false);
	let isSettingsOpen = $state(false);
	type UpdateStatus = { currentVersion: string; latestVersion: string | null; releaseUrl: string | null; checkedAt: string | null; status: 'checking' | 'up-to-date' | 'available' | 'no-release' | 'error' };
	let updateStatus = $state<UpdateStatus | null>(null);
	let checkingUpdates = $state(false);
	let updateRetryTimer: ReturnType<typeof setTimeout> | undefined;
	let updateDialog = $state<HTMLDialogElement | null>(null);
	let updateDialogTrigger: HTMLElement | null = null;
	let initialUpdateNoticePending = true;
	let refreshingClient = $state(false);
	let clientUpdateDismissed = $state(false);
	let clientUpdateCheckInProgress = false;
	let lastClientUpdateCheck = 0;
	async function checkClientUpdate() {
		if (document.visibilityState !== 'visible' || updated.current || clientUpdateCheckInProgress || Date.now() - lastClientUpdateCheck < 1000) return;
		clientUpdateCheckInProgress = true;
		lastClientUpdateCheck = Date.now();
		try {
			await Promise.all([
				updated.check(),
				navigator.serviceWorker?.getRegistration().then((registration) => registration?.update())
			]);
		} catch {
			// A server restart or offline connection can make this check fail temporarily.
		} finally {
			clientUpdateCheckInProgress = false;
		}
	}
	async function refreshClient() {
		if (refreshingClient) return;
		refreshingClient = true;
		try {
			const registration = await navigator.serviceWorker?.getRegistration();
			if (registration?.waiting) {
				await new Promise<void>((resolve) => {
					const timeout = setTimeout(resolve, 2000);
					navigator.serviceWorker.addEventListener('controllerchange', () => {
						clearTimeout(timeout);
						resolve();
					}, { once: true });
					registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
				});
			}
		} finally {
			window.location.reload();
		}
	}
	function openUpdateDialog() {
		initialUpdateNoticePending = false;
		updateDialogTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		if (updateDialog && !updateDialog.open) updateDialog.showModal();
		void refreshUpdateStatus(true);
	}
	function showInitialUpdateNotice(status: UpdateStatus) {
		if (!initialUpdateNoticePending || status.status === 'checking') return;
		initialUpdateNoticePending = false;
		if (status.status !== 'available' || !status.latestVersion || !updateDialog || updateDialog.open) return;
		const storageKey = 'aporia-update-notice';
		try {
			if (sessionStorage.getItem(storageKey) === status.latestVersion) return;
			sessionStorage.setItem(storageKey, status.latestVersion);
		} catch {
			// The notice still works when browser storage is unavailable.
		}
		updateDialogTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		updateDialog.showModal();
	}
	async function refreshUpdateStatus(force = false) {
		if (checkingUpdates) return;
		checkingUpdates = true;
		try {
			const response = await fetch('/api/updates', { method: force ? 'POST' : 'GET', cache: 'no-store' });
			if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('Update check failed');
			updateStatus = await response.json();
			if (updateStatus?.status === 'checking') updateRetryTimer = setTimeout(() => void refreshUpdateStatus(), 2000);
			else if (updateStatus) showInitialUpdateNotice(updateStatus);
		} catch {
			updateStatus = { currentVersion: updateStatus?.currentVersion ?? 'Unknown', latestVersion: null, releaseUrl: null, checkedAt: null, status: 'error' };
		} finally { checkingUpdates = false; }
	}
	function savedStartupPage() {
		return data.startupMode === 'last' ? 'last' : data.defaultPageId ? `page:${data.defaultPageId}` : 'first';
	}
	let startupPageSelection = $state(savedStartupPage());
	let isSavingStartupPage = $state(false);
	let startupPageError = $state('');
	let isStartupPageMenuOpen = $state(false);
	let startupPageMenuEl = $state<HTMLDetailsElement | null>(null);
	$effect(() => {
		if (!isSavingStartupPage) startupPageSelection = savedStartupPage();
	});
	let isSharePageMenuOpen = $state(false);
	let sharePageMenuEl = $state<HTMLDetailsElement | null>(null);
	let isSavingSharePage = $state(false);
	let sharePageSettingError = $state('');

	async function saveDefaultSharePage(pageId: string) {
		if (isSavingSharePage) return;
		isSavingSharePage = true;
		isSharePageMenuOpen = false;
		sharePageSettingError = '';
		try {
			const response = await fetch('/api/settings', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: 'aporia-default-share-page', value: pageId })
			});
			if (!response.ok) throw new Error('Failed to save');
			await invalidateAll();
		} catch {
			sharePageSettingError = 'Could not save the sharing page. Please try again.';
		} finally {
			isSavingSharePage = false;
		}
	}
	let isEditorTextSizeOpen = $state(false);
	let isCreatePageMenuOpen = $state(false);
	let createPageMenuEl = $state<HTMLDivElement | null>(null);
	let isCleanupInProgress = $state(false);
	let pendingTrashAction = $state<'empty' | 'uploads' | null>(null);
	let trashConfirmCancelButton = $state<HTMLButtonElement | null>(null);
	let trashActionTrigger = $state<HTMLButtonElement | null>(null);
	let isEmptyTrashInProgress = $state(false);
	let cleanupMessage = $state('');
	let cleanupMessageIsSuccess = $state(false);
	let cleanupMessageTimer: ReturnType<typeof setTimeout> | undefined;
	let unusedUploadCount = $state<number | null>(null);
	let isCountingUnusedUploads = $state(false);
	let unusedUploadCountError = $state('');
	let refreshUnusedUploadCountAgain = false;
	let notionImportInput = $state<HTMLInputElement | null>(null);
	let notionImportFile = $state<File | null>(null);
	let notionImportPreview = $state<{
		pageCount: number;
		databaseCount: number;
		imageCount: number;
		remoteImageCount: number;
		skippedImageCount: number;
		warnings: string[];
	} | null>(null);
	let isNotionPreviewInProgress = $state(false);
	let isNotionImportInProgress = $state(false);
	let notionImportMessage = $state('');
	let notionImportError = $state('');
	let notionImportDialogOpen = $state(false);

	let backupRestoreInput = $state<HTMLInputElement | null>(null);
	let isBackupRestoring = $state(false);
	type NativeSharedImage = { id: string; name?: string; mimeType?: string; size?: number };
	type NativeSharedContent = { id: string; title?: string; text?: string; url?: string; images?: NativeSharedImage[] };
	type NativeShareWindow = Window & {
		__APORIA_NATIVE_SHARE_QUEUE__?: NativeSharedContent[];
		AporiaSharedImage?: { readImageBase64: (shareId: string, imageId: string) => string };
	};
	let activeLinkShare = $state<NativeSharedContent | null>(null);
	let shareLinkTitle = $state('');
	let shareTargetPageId = $state('');
	let shareTargetError = $state('');
	let isUnlockingSharePage = $state(false);
	let isSavingSharedItem = $state(false);
	let isProcessingNativeShare = false;

	function suggestedSharedLinkTitle(shared: NativeSharedContent) {
		const suppliedTitle = shared.title?.trim();
		if (suppliedTitle && suppliedTitle !== shared.url) return suppliedTitle;
		try {
			return new URL(shared.url || '').hostname.replace(/^www\./i, '') || 'Shared link';
		} catch {
			return 'Shared link';
		}
	}

	function sharedItemsLabel(shared: NativeSharedContent) {
		const items = shared.images ?? [];
		const isImages = items.length > 0 && items.every((item) => item.mimeType?.startsWith('image/'));
		const noun = isImages ? 'image' : 'file';
		return `${items.length} ${noun}${items.length === 1 ? '' : 's'}`;
	}

	function finishNativeShare(shared: NativeSharedContent, discard = false) {
		const shareWindow = window as NativeShareWindow;
		const queue = shareWindow.__APORIA_NATIVE_SHARE_QUEUE__;
		if (queue?.[0]?.id !== shared.id) return false;
		queue.shift();
		if (shared.id) {
			window.location.href = `aporia-native://share-ack?id=${encodeURIComponent(shared.id)}`;
		}
		activeLinkShare = null;
		shareLinkTitle = '';
		shareTargetPageId = '';
		shareTargetError = '';
		if (discard) queueMicrotask(() => void processNativeShares());
		return true;
	}

	function requestEditorFlush(pageId: string, purpose: 'share' | 'cleanup' = 'share'): Promise<boolean> {
		return new Promise((resolve) => {
			const detail: {
				pageId: string;
				purpose: 'share' | 'cleanup';
				handled: boolean;
				resolve: (saved: boolean) => void;
			} = { pageId, purpose, handled: false, resolve };
			window.dispatchEvent(new CustomEvent('aporia-flush-page', { detail }));
			if (!detail.handled) resolve(true);
		});
	}

	async function unlockSharePage() {
		const targetPageId = shareTargetPageId;
		if (!targetPageId || isUnlockingSharePage || isSavingSharedItem) return;
		isUnlockingSharePage = true;
		shareTargetError = '';
		try {
			if (!(await requestEditorFlush(targetPageId))) {
				throw new Error('Save the current page changes before unlocking this page.');
			}
			await invalidateAll();
			const target = data.activePages?.find((candidate) => candidate.id === targetPageId);
			if (!target) throw new Error('That page is no longer available.');
			if (!target.isLocked) return;
			const response = await fetch(`/api/pages/${encodeURIComponent(targetPageId)}/lock`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ isLocked: false, expectedVersion: target.version })
			});
			const result = await response.json();
			await invalidateAll();
			if (!response.ok || !result.success) throw new Error(result.error || 'Aporia could not unlock this page.');
		} catch (error) {
			shareTargetError = error instanceof Error ? error.message : 'Aporia could not unlock this page.';
		} finally {
			isUnlockingSharePage = false;
		}
	}

	async function addSharedContentToPage() {
		const shared = activeLinkShare;
		const targetPageId = shareTargetPageId;
		if (!shared || !targetPageId || isSavingSharedItem || isUnlockingSharePage) return;

		isSavingSharedItem = true;
		shareTargetError = '';
		try {
			if (!(await requestEditorFlush(targetPageId))) {
				throw new Error('Save the current page changes before adding this item.');
			}
			const response = await fetch('/api/share-target', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...shared, targetPageId, bookmarkTitle: shareLinkTitle })
			});
			const result = await response.json();
			if (!response.ok || !result.success || typeof result.pageId !== 'string') {
				throw new Error(result.error || 'Aporia could not add this item.');
			}

			finishNativeShare(shared);
			await invalidateAll();
			await goto(`/${encodeURIComponent(result.pageId)}`);
			void processNativeShares();
		} catch (error) {
			shareTargetError = error instanceof Error ? error.message : 'Aporia could not add this item.';
			await invalidateAll();
		} finally {
			isSavingSharedItem = false;
		}
	}

	async function addSharedFilesToPage() {
		const shared = activeLinkShare;
		const targetPageId = shareTargetPageId;
		if (!shared?.images?.length || !targetPageId || isSavingSharedItem || isUnlockingSharePage) return;

		isSavingSharedItem = true;
		shareTargetError = '';
		try {
			if (!(await requestEditorFlush(targetPageId))) {
				throw new Error('Save the current page changes before adding these files.');
			}
			const bridge = (window as NativeShareWindow).AporiaSharedImage;
			if (!bridge) throw new Error('File sharing requires the updated Aporia APK.');

			const formData = new FormData();
			formData.set('targetPageId', targetPageId);
			formData.set('shareId', shared.id);
			for (const image of shared.images) {
				const encoded = bridge.readImageBase64(shared.id, image.id);
				if (!encoded) throw new Error('A shared file is no longer available. Share it again.');
				const binary = window.atob(encoded);
				const bytes = new Uint8Array(binary.length);
				for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
				const file = new File([bytes], image.name || 'Shared file', {
					type: image.mimeType || 'application/octet-stream'
				});
				formData.append('files', file, file.name);
			}

			const response = await fetch('/api/share-target', { method: 'POST', body: formData });
			const result = await response.json();
			if (!response.ok || !result.success || typeof result.pageId !== 'string') {
				throw new Error(result.error || 'Aporia could not add these files.');
			}

			finishNativeShare(shared);
			await invalidateAll();
			await goto(`/${encodeURIComponent(result.pageId)}`);
			void processNativeShares();
		} catch (error) {
			shareTargetError = error instanceof Error ? error.message : 'Aporia could not add these files.';
			await invalidateAll();
		} finally {
			isSavingSharedItem = false;
		}
	}

	async function processNativeShares() {
		if (typeof window === 'undefined' || isProcessingNativeShare) return;
		if (window.location.pathname === '/login' || window.location.pathname === '/setup') return;

		const shareWindow = window as NativeShareWindow;
		const queue = shareWindow.__APORIA_NATIVE_SHARE_QUEUE__;
		if (!queue?.length) return;

		isProcessingNativeShare = true;
		try {
			const shared = queue[0];
			if (activeLinkShare?.id !== shared.id) {
				await invalidateAll();
				activeLinkShare = shared;
				shareLinkTitle = shared.url ? suggestedSharedLinkTitle(shared) : '';
				shareTargetPageId = data.defaultSharePageId || currentPageId || '';
				shareTargetError = '';
			}
		} catch (error) {
			console.error('Failed to save Android shared content:', error);
			alert(error instanceof Error ? error.message : 'Aporia could not save this shared item.');
		} finally {
			isProcessingNativeShare = false;
		}
	}

	async function selectBackupRestore(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;

		if (!confirm('Restoring a backup will replace your current workspace database and files. Are you sure you want to proceed?')) {
			input.value = '';
			return;
		}

		isBackupRestoring = true;
		try {
			const formData = new FormData();
			formData.append('file', file);

			const res = await fetch('/api/backup/restore', {
				method: 'POST',
				body: formData
			});
			const result = await res.json();
			if (result.success) {
				alert(result.message || 'Workspace restored successfully');
				isSettingsOpen = false;
				await invalidateAll();
			} else {
				alert('Failed to restore backup: ' + (result.error || 'Unknown error'));
			}
		} catch (err: any) {
			alert('Failed to restore backup: ' + (err?.message || 'Network error'));
		} finally {
			isBackupRestoring = false;
			input.value = '';
		}
	}
	function initialSidebarWidth() {
		return data.sidebarWidth ?? 240;
	}

	function initialDarkMode() {
		return data.isDarkMode ?? false;
	}

	function initialExpandedNodes() {
		return new Set<string>(data.expandedSidebarPageIds ?? []);
	}

	function initialExpandedNodesRevision() {
		return data.expandedSidebarStateUpdatedAt ?? 0;
	}

	let sidebarWidth = $state(initialSidebarWidth());
	let isResizing = $state(false);
	
	// Track expanded nodes in the page tree sidebar
	let expandedNodes = $state(initialExpandedNodes());
	let sidebarFolderPageIds = $derived(new Set<string>(data.sidebarFolderPageIds ?? []));
	const expandedNodesStorageKey = 'aporia-expanded-sidebar-pages';
	let expandedNodesSaveQueue = Promise.resolve();
	let expandedNodesRevision = initialExpandedNodesRevision();
	const editorTextSizeStorageKey = 'aporia-editor-text-size';
	const editorTextSizeOptions = [
		{ value: 14, label: 'Small' },
		{ value: 16, label: 'Default' },
		{ value: 18, label: 'Large' },
		{ value: 20, label: 'Largest' }
	] as const;

	// Search States
	let isSearchOpen = $state(false);
	let isSidebarSearchVisible = $state(false);
	let searchQuery = $state('');
	let searchResults = $state<any[]>([]);
	let searchFocusedIndex = $state(0);
	const searchController = createSearchController({
		search: async (query) => {
			const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
			if (!response.ok) throw new Error(`Search failed: HTTP ${response.status}`);
			return (await response.json()).results || [];
		},
		onResults: (results: any[]) => { searchResults = results; searchFocusedIndex = 0; },
		onError: (error) => console.error(error)
	});
	let sidebarSearchInputEl = $state<HTMLInputElement | null>(null);
	let searchContainerEl = $state<HTMLDivElement | null>(null);
	let editorTextSizeMenuEl = $state<HTMLDivElement | null>(null);

	// Inline editing title states
	let editingPageId = $state<string | null>(null);
	let editingTitleText = $state('');
	let draggedPageId = $state<string | null>(null);
	let dropTarget = $state<{ id: string; placement: 'before' | 'inside' | 'after' } | null>(null);
	// Dropdown menu state
	let openMenuPageId = $state<string | null>(null);
	let colorPickerPageId = $state<string | null>(null);
	$effect(() => {
		if (colorPickerPageId !== openMenuPageId) colorPickerPageId = null;
	});
	let isPageMenuAbove = $state(false);
	let pageMenuMaxHeight = $state(0);
	let pendingPageDelete = $state<{ id: string; title: string; version: string } | null>(null);
	let pageDeleteCancelButton = $state<HTMLButtonElement | null>(null);

	$effect(() => {
		if (pendingPageDelete) pageDeleteCancelButton?.focus();
	});

	$effect(() => {
		if (pendingTrashAction) trashConfirmCancelButton?.focus();
	});

	function closeTrashConfirmation() {
		pendingTrashAction = null;
		requestAnimationFrame(() => trashActionTrigger?.focus());
	}

	function closePageDeleteConfirmation() {
		const pageId = pendingPageDelete?.id;
		pendingPageDelete = null;
		if (pageId && typeof window !== 'undefined') {
			requestAnimationFrame(() => document.getElementById(`page-delete-trigger-${pageId}`)?.focus());
		}
	}

	function openMobilePageMenu(id: string, row: HTMLElement) {
		const nav = row.closest('.sidebar-nav');
		const menuHeight = sidebarFolderPageIds.has(id) ? 280 : 195;
		if (nav) {
			const navRect = nav.getBoundingClientRect();
			const rowRect = row.getBoundingClientRect();
			const above = rowRect.top - navRect.top;
			const below = navRect.bottom - rowRect.bottom;
			isPageMenuAbove = below < menuHeight && above > below;
			pageMenuMaxHeight = Math.max(0, (isPageMenuAbove ? above : below) + 4);
		}
		openMenuPageId = id;
	}

	const sidebarCreateNavigation = createSidebarCreateNavigation({
		isMobile: () => isMobile,
		setSidebarOpen: (open) => { isSidebarOpen = open; },
		onStart: () => { openMenuPageId = null; isCreatePageMenuOpen = false; }
	});

	// Active page tracking from route params
	let currentPageId = $derived($page.params.id || null);
	let currentPage = $derived(data.activePages?.find((page) => page.id === currentPageId));
	$effect(() => {
		if (currentPageId && currentPage) {
			document.cookie = `aporia-last-opened-page=${encodeURIComponent(currentPageId)}; path=/; max-age=31536000; SameSite=Lax`;
		}
	});
	let isCurrentPageFullWidth = $state(false);
	let canvasEl = $state<HTMLDivElement | null>(null);
	let isFullWidthRequestInFlight = $state(false);
	const pageMutation = setContext<{ run?: (pageId: string, fallbackVersion: string, mutate: (version: string) => Promise<string>) => Promise<void> }>('page-mutation', {});
	let isAuthRoute = $derived($page.url.pathname === '/login' || $page.url.pathname === '/setup' || $page.url.pathname === '/change-password');

	$effect(() => {
		isCurrentPageFullWidth = currentPage?.isFullWidth === 1;
	});

	function editorTextSizeStorageKeyForPage(pageId: string) {
		return `${editorTextSizeStorageKey}:${pageId}`;
	}

	function persistExpandedNodes(nodes: Set<string>) {
		expandedNodesRevision = Math.max(Date.now(), expandedNodesRevision + 1);
		const serializedNodes = serializeExpandedSidebarState(nodes, expandedNodesRevision);
		localStorage.setItem(expandedNodesStorageKey, serializedNodes);
		const encodedCookieState = encodeURIComponent(serializedNodes);
		if (encodedCookieState.length <= 3800) {
			document.cookie = `${expandedNodesStorageKey}=${encodedCookieState}; path=/; max-age=31536000; SameSite=Lax`;
		} else {
			document.cookie = `${expandedNodesStorageKey}=; path=/; max-age=0; SameSite=Lax`;
		}
		expandedNodesSaveQueue = expandedNodesSaveQueue
			.catch(() => undefined)
			.then(async () => {
				const response = await fetch('/api/settings', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ key: expandedNodesStorageKey, value: serializedNodes }),
					keepalive: true
				});
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
			})
			.catch((error) => console.error('Failed to persist expanded sidebar pages:', error));
	}

	$effect(() => {
		const pageId = currentPageId;
		if (typeof window === 'undefined') return;

		if (!pageId) {
			editorTextSize = 16;
			return;
		}

		const serverEditorTextSize = data.editorTextSizes?.[pageId];
		const localEditorTextSize = Number(localStorage.getItem(editorTextSizeStorageKeyForPage(pageId)));
		editorTextSize = editorTextSizeOptions.some((option) => option.value === serverEditorTextSize)
			? serverEditorTextSize
			: editorTextSizeOptions.some((option) => option.value === localEditorTextSize)
				? localEditorTextSize
				: 16;
	});

	// Breadcrumb path tracking
	let breadcrumbs = $derived.by(() => {
		if (!currentPageId || !data.activePages) return [];
		const path: any[] = [];
		const pagesMap = new Map(data.activePages.map((p) => [p.id, p]));
		let current = pagesMap.get(currentPageId);
		while (current) {
			path.unshift(current);
			current = current.parentId ? pagesMap.get(current.parentId) : undefined;
		}
		return path;
	});

	// Tree structure derived from active database pages
	let pageTree = $derived(buildTree(data.activePages || []));
	let sharePageOptions = $derived(flattenPageTree(pageTree));
	let selectedSharePage = $derived(data.activePages?.find((candidate) => candidate.id === shareTargetPageId));

	function flattenPageTree(nodes: any[], depth = 0): Array<{ page: any; depth: number }> {
		return nodes.flatMap((node) => [
			{ page: node, depth },
			...flattenPageTree(node.children || [], depth + 1)
		]);
	}

	function buildTree(flatPages: any[]) {
		const map = new Map();
		const roots: any[] = [];
		
		for (const p of flatPages) {
			map.set(p.id, { ...p, children: [] });
		}
		
		for (const p of flatPages) {
			const mapped = map.get(p.id);
			if (p.parentId === null) {
				roots.push(mapped);
			} else {
				const parent = map.get(p.parentId);
				if (parent) {
					parent.children.push(mapped);
				} else {
					roots.push(mapped);
				}
			}
		}

		const sortNode = (node: any) => {
			node.children.sort((a: any, b: any) => a.position - b.position);
			node.children.forEach(sortNode);
		};

		roots.sort((a, b) => a.position - b.position);
		roots.forEach(sortNode);

		return roots;
	}

	onMount(() => {
		const viewport = window.visualViewport;
		const updateMobileViewport = () => {
			// The keyboard can shrink and pan the visual viewport without resizing
			// the layout viewport. Leave pinch zoom under the browser's control.
			const useVisualViewport = isMobile && viewport?.scale === 1;
			mobileViewportHeight = useVisualViewport ? viewport.height : null;
			mobileViewportTop = useVisualViewport ? viewport.offsetTop : null;
		};
		const handleResize = () => {
			const nextIsMobile = window.innerWidth < 768;

			// Opening the on-screen keyboard in an installed PWA can emit a resize
			// event without changing the responsive breakpoint. Do not close the
			// drawer for those viewport resizes after it has been opened.
			if (nextIsMobile !== isMobile) {
				isMobile = nextIsMobile;
				if (nextIsMobile) isSidebarOpen = false;
			}
			updateMobileViewport();
		};
		
		handleResize();
		const handleClientVisibility = () => void checkClientUpdate();
		document.addEventListener('visibilitychange', handleClientVisibility);
		window.addEventListener('focus', handleClientVisibility);
		void checkClientUpdate();
		if (data.serverUpdatesEnabled) void refreshUpdateStatus();
		const updateStatusTimer = setInterval(() => { if (data.serverUpdatesEnabled) void refreshUpdateStatus(); }, 60 * 60 * 1000);
		isNativeAndroidApp = /AporiaAndroid/i.test(navigator.userAgent);
		window.addEventListener('resize', handleResize);
		viewport?.addEventListener('resize', updateMobileViewport);
		viewport?.addEventListener('scroll', updateMobileViewport);
		const handleNativeShare = () => void processNativeShares();
		window.addEventListener('aporia-native-share', handleNativeShare);
		void processNativeShares();

		const handleClickOutside = (e: MouseEvent) => {
			const target = e.target;
			if (
				isSidebarSearchVisible &&
				searchContainerEl &&
				target instanceof Element &&
				!searchContainerEl.contains(target) &&
				!target.closest('.sidebar-search-toggle')
			) {
				closeSidebarSearch();
			}
			if (isEditorTextSizeOpen && editorTextSizeMenuEl && !editorTextSizeMenuEl.contains(e.target as Node)) {
				isEditorTextSizeOpen = false;
			}
			if (isCreatePageMenuOpen && createPageMenuEl && !createPageMenuEl.contains(e.target as Node)) {
				isCreatePageMenuOpen = false;
			}
			if (isStartupPageMenuOpen && startupPageMenuEl && !startupPageMenuEl.contains(e.target as Node)) {
				isStartupPageMenuOpen = false;
			}
			if (isSharePageMenuOpen && sharePageMenuEl && !sharePageMenuEl.contains(e.target as Node)) {
				isSharePageMenuOpen = false;
			}
			if (openMenuPageId) {
				openMenuPageId = null;
			}
		};
		window.addEventListener('click', handleClickOutside);
		const refreshTrashOnFocus = () => { if (isTrashOpen) void refreshUnusedUploadCount(); };
		window.addEventListener('focus', refreshTrashOnFocus);

		// Sidebar width cookie migration & restoration
		if (!document.cookie.includes('sidebar-width=')) {
			const savedWidth = localStorage.getItem('sidebar-width');
			if (savedWidth) {
				sidebarWidth = parseInt(savedWidth, 10);
				document.cookie = `sidebar-width=${savedWidth}; path=/; max-age=31536000; SameSite=Lax`;
			}
		}

		const savedExpandedNodes = localStorage.getItem(expandedNodesStorageKey);
		const localExpandedState = parseExpandedSidebarState(savedExpandedNodes);
		const localStateDiffersAtSameRevision =
			localExpandedState.updatedAt === expandedNodesRevision &&
			JSON.stringify(localExpandedState.ids) !== JSON.stringify([...expandedNodes]);
		if (
			savedExpandedNodes &&
			(
				!data.hasExpandedSidebarState ||
				localExpandedState.updatedAt > expandedNodesRevision ||
				localStateDiffersAtSameRevision
			)
		) {
			expandedNodes = new Set(localExpandedState.ids);
			expandedNodesRevision = Math.max(expandedNodesRevision, localExpandedState.updatedAt);
			persistExpandedNodes(expandedNodes);
		} else if (data.hasExpandedSidebarState) {
			localStorage.setItem(
				expandedNodesStorageKey,
				serializeExpandedSidebarState(expandedNodes, expandedNodesRevision)
			);
		}

		// Dark Mode Initialization
		if (
			localStorage.theme === 'dark' || 
			(!('theme' in localStorage) && window.matchMedia('(prefers-color-scheme: dark)').matches)
		) {
			isDarkMode = true;
			document.documentElement.classList.add('dark');
			document.cookie = 'theme=dark; path=/; max-age=31536000; SameSite=Lax';
		} else {
			isDarkMode = false;
			document.documentElement.classList.remove('dark');
			document.cookie = 'theme=light; path=/; max-age=31536000; SameSite=Lax';
		}

		return () => {
			document.removeEventListener('visibilitychange', handleClientVisibility);
			window.removeEventListener('focus', handleClientVisibility);
			clearInterval(updateStatusTimer);
			clearTimeout(updateRetryTimer);
			clearTimeout(cleanupMessageTimer);
			window.removeEventListener('resize', handleResize);
			viewport?.removeEventListener('resize', updateMobileViewport);
			viewport?.removeEventListener('scroll', updateMobileViewport);
			window.removeEventListener('aporia-native-share', handleNativeShare);
			window.removeEventListener('click', handleClickOutside);
			window.removeEventListener('focus', refreshTrashOnFocus);
		};
	});

	afterNavigate((navigation) => {
		closeSidebarSearch();
		if (navigation.type !== 'enter' && navigation.from?.url.pathname !== navigation.to?.url.pathname) {
			isSettingsOpen = false;
			isTrashOpen = false;
		}
		sidebarCreateNavigation.afterNavigate();
		if (
			navigation.type !== 'enter' &&
			navigation.from?.url.pathname !== navigation.to?.url.pathname &&
			!window.matchMedia('(prefers-reduced-motion: reduce)').matches
		) {
			const hasViewportAnchoredControls = canvasEl?.querySelector('.page-status-controls');
			canvasEl?.animate(
				hasViewportAnchoredControls
					? [{ opacity: 0.96 }, { opacity: 1 }]
					: [
							{ opacity: 0.96, transform: 'translateY(6px)' },
							{ opacity: 1, transform: 'translateY(0)' }
						],
				{ duration: 180, easing: 'ease-out' }
			);
		}
		void processNativeShares();
	});

	async function handleSearchInput() {
		await searchController.update(searchQuery);
	}

	function handleSearchKeydown(e: KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			if (searchResults.length > 0) {
				searchFocusedIndex = (searchFocusedIndex + 1) % searchResults.length;
			}
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			if (searchResults.length > 0) {
				searchFocusedIndex = (searchFocusedIndex - 1 + searchResults.length) % searchResults.length;
			}
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (searchResults[searchFocusedIndex]) {
				selectSearchResult(searchResults[searchFocusedIndex]);
			}
		} else if (e.key === 'Escape') {
			closeSidebarSearch();
		}
	}

	function selectSearchResult(result: any) {
		isSearchOpen = false;
		goto(`/${result.id}?highlight=${encodeURIComponent(searchQuery)}`);
	}

	function startResizing(e: MouseEvent) {
		e.preventDefault();
		isResizing = true;
		document.body.style.userSelect = 'none';
		document.body.style.cursor = 'ew-resize';
		
		const handleMouseMove = (moveEvent: MouseEvent) => {
			sidebarWidth = Math.max(160, Math.min(480, moveEvent.clientX));
		};
		const handleMouseUp = () => {
			isResizing = false;
			document.body.style.userSelect = '';
			document.body.style.cursor = '';
			window.removeEventListener('mousemove', handleMouseMove);
			window.removeEventListener('mouseup', handleMouseUp);
			localStorage.setItem('sidebar-width', String(sidebarWidth));
			document.cookie = `sidebar-width=${sidebarWidth}; path=/; max-age=31536000; SameSite=Lax`;
		};
		window.addEventListener('mousemove', handleMouseMove);
		window.addEventListener('mouseup', handleMouseUp);
	}

	function toggleSidebar() {
		isSidebarOpen = !isSidebarOpen;
	}

	function showSidebarSearch() {
		isSidebarSearchVisible = true;
		requestAnimationFrame(() => sidebarSearchInputEl?.focus());
	}

	function closeSidebarSearch() {
		searchQuery = '';
		void searchController.update('');
		isSidebarSearchVisible = false;
		isSearchOpen = false;
	}

	function toggleTheme() {
		isDarkMode = !isDarkMode;
		if (isDarkMode) {
			document.documentElement.classList.add('dark');
			localStorage.theme = 'dark';
			document.cookie = 'theme=dark; path=/; max-age=31536000; SameSite=Lax';
		} else {
			document.documentElement.classList.remove('dark');
			localStorage.theme = 'light';
			document.cookie = 'theme=light; path=/; max-age=31536000; SameSite=Lax';
		}
	}

	function toggleNodeExpand(id: string, e: MouseEvent) {
		e.stopPropagation();
		const next = new Set(expandedNodes);
		if (next.has(id)) {
			next.delete(id);
		} else {
			next.add(id);
		}
		expandedNodes = next;
		persistExpandedNodes(next);
	}

	async function toggleFullWidth() {
		if (!currentPageId || !currentPage || isFullWidthRequestInFlight) return;

		const previousValue = isCurrentPageFullWidth;
		const pageId = currentPageId;
		const pageVersion = currentPage.version;
		const nextValue = !previousValue;
		isCurrentPageFullWidth = nextValue;
		isFullWidthRequestInFlight = true;

		try {
			const mutate = async (expectedVersion: string) => {
				const response = await fetch(`/api/pages/${pageId}/layout`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ isFullWidth: nextValue, expectedVersion })
				});
				const result = await response.json();
				if (!response.ok || !result.success) throw new Error(result.error || `HTTP ${response.status}`);
				return result.version as string;
			};
			if (pageMutation.run) await pageMutation.run(pageId, pageVersion, mutate);
			else await mutate(pageVersion);
			await invalidateAll();
		} catch (error) {
			isCurrentPageFullWidth = previousValue;
			console.error('Full-width update failed:', error);
		} finally {
			isFullWidthRequestInFlight = false;
		}
	}

	function setEditorTextSize(size: number) {
		if (!currentPageId || !editorTextSizeOptions.some((option) => option.value === size)) return;
		editorTextSize = size;
		const pageId = currentPageId;
		localStorage.setItem(editorTextSizeStorageKeyForPage(pageId), String(size));
		void fetch('/api/settings', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ key: editorTextSizeStorageKeyForPage(pageId), value: String(size) })
		}).then((response) => {
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
		}).catch((error) => {
			console.error('Failed to save editor text size:', error);
		});
	}

	function isCurrentPageInSubtree(rootId: string): boolean {
		let candidateId = currentPageId;
		const pagesById = new Map((data.activePages || []).map((page) => [page.id, page]));
		while (candidateId) {
			if (candidateId === rootId) return true;
			candidateId = pagesById.get(candidateId)?.parentId ?? null;
		}
		return false;
	}

	function formatBytes(bytes: number): string {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	}

	async function refreshUnusedUploadCount() {
		if (isCountingUnusedUploads) { refreshUnusedUploadCountAgain = true; return; }
		isCountingUnusedUploads = true;
		unusedUploadCount = null;
		unusedUploadCountError = '';
		try {
			if (currentPageId && !(await requestEditorFlush(currentPageId, 'cleanup'))) {
				throw new Error('Finish uploads and save your page changes before counting unused uploads.');
			}
			const response = await fetch('/api/assets/cleanup', { cache: 'no-store' });
			const result = await response.json();
			if (!response.ok || !result.success) throw new Error(result.error || 'Unable to count unused uploads');
			unusedUploadCount = result.count;
		} catch (error) {
			unusedUploadCountError = error instanceof Error ? error.message : 'Unable to count unused uploads';
		} finally {
			isCountingUnusedUploads = false;
			if (refreshUnusedUploadCountAgain) {
				refreshUnusedUploadCountAgain = false;
				void refreshUnusedUploadCount();
			}
		}
	}

	async function cleanUnusedUploads() {
		if (isCleanupInProgress) return;

		isCleanupInProgress = true;
		clearTimeout(cleanupMessageTimer);
		cleanupMessage = '';
		cleanupMessageIsSuccess = false;
		try {
			if (isSavingSharedItem || isNotionImportInProgress || isBackupRestoring) {
				throw new Error('Finish the current upload or import before cleaning unused uploads.');
			}
			if (currentPageId && !(await requestEditorFlush(currentPageId, 'cleanup'))) {
				throw new Error('Finish uploads and save your page changes before cleaning unused uploads.');
			}
			const response = await fetch('/api/assets/cleanup', { method: 'POST' });
			const result = await response.json();
			if (!response.ok || !result.success) throw new Error(result.error || 'Unable to clean uploads');
			cleanupMessage = result.removed === 0
				? 'No unused uploaded items found.'
				: `Removed ${result.removed} unused item${result.removed === 1 ? '' : 's'} (${formatBytes(result.bytesFreed)}).`;
			cleanupMessageIsSuccess = true;
			cleanupMessageTimer = setTimeout(() => { cleanupMessage = ''; }, 4000);
			await refreshUnusedUploadCount();
		} catch (error) {
			cleanupMessage = error instanceof Error ? error.message : 'Unable to clean uploads';
		} finally {
			isCleanupInProgress = false;
		}
	}

	async function previewNotionImport(file: File) {
		isNotionPreviewInProgress = true;
		notionImportPreview = null;
		notionImportMessage = '';
		notionImportError = '';
		try {
			const formData = new FormData();
			formData.set('archive', file);
			const response = await fetch('/api/import/notion/preview', { method: 'POST', body: formData });
			const result = await response.json();
			if (!response.ok || !result.success) throw new Error(result.error || 'Unable to read the Notion export');
			notionImportPreview = result.preview;
		} catch (error) {
			notionImportFile = null;
			notionImportError = error instanceof Error ? error.message : 'Unable to read the Notion export';
			notionImportMessage = error instanceof Error ? error.message : 'Unable to read the Notion export';
			notionImportDialogOpen = true;
		} finally {
			isNotionPreviewInProgress = false;
		}
	}

	function selectNotionImport(event: Event) {
		const file = (event.currentTarget as HTMLInputElement).files?.[0];
		if (!file) return;
		notionImportFile = file;
		notionImportDialogOpen = true;
		void previewNotionImport(file);
	}

	async function applyNotionImport() {
		if (!notionImportFile || !notionImportPreview || isNotionImportInProgress) return;

		isNotionImportInProgress = true;
		notionImportMessage = '';
		notionImportError = '';
		try {
			const formData = new FormData();
			formData.set('archive', notionImportFile);
			const response = await fetch('/api/import/notion/apply', { method: 'POST', body: formData });
			const result = await response.json();
			if (!response.ok || !result.success) throw new Error(result.error || 'Unable to import the Notion export');
			notionImportMessage = `Imported ${result.result.pageCount} page${result.result.pageCount === 1 ? '' : 's'} into “${result.result.rootTitle}”.`;
			notionImportFile = null;
			notionImportPreview = null;
			notionImportError = '';
			notionImportDialogOpen = true;
			if (notionImportInput) notionImportInput.value = '';
			await invalidateAll();
		} catch (error) {
			notionImportError = error instanceof Error ? error.message : 'Unable to import the Notion export';
		} finally {
			isNotionImportInProgress = false;
		}
	}

	function startEditingTitle(id: string, currentTitle: string, e: MouseEvent) {
		e.stopPropagation();
		editingPageId = id;
		editingTitleText = currentTitle;
	}

	function cancelEditingTitle() {
		editingPageId = null;
	}

	function isValidDropTarget(targetId: string) {
		if (draggedPageId === null || draggedPageId === targetId) return false;

		let ancestorId: string | null = targetId;
		while (ancestorId !== null) {
			if (ancestorId === draggedPageId) return false;
			const ancestor = data.activePages?.find((page) => page.id === ancestorId);
			ancestorId = ancestor?.parentId ?? null;
		}

		return true;
	}

	function getDropPlacement(event: DragEvent): 'before' | 'inside' | 'after' {
		const row = event.currentTarget as HTMLElement;
		const { top, height } = row.getBoundingClientRect();
		const verticalPosition = event.clientY - top;

		if (verticalPosition < height * 0.25) return 'before';
		if (verticalPosition > height * 0.75) return 'after';
		return 'inside';
	}

	function handleDragStart(event: DragEvent, node: any) {
		if (isMobile || editingPageId !== null) {
			event.preventDefault();
			return;
		}

		draggedPageId = node.id;
		event.dataTransfer?.setData('text/plain', String(node.id));
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
	}

	function handleDragOver(event: DragEvent, node: any) {
		if (!isValidDropTarget(node.id)) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
		dropTarget = { id: node.id, placement: getDropPlacement(event) };
	}

	function clearDragState() {
		draggedPageId = null;
		dropTarget = null;
	}

	async function handleDrop(event: DragEvent, node: any) {
		event.preventDefault();
		if (!isValidDropTarget(node.id) || !dropTarget || dropTarget.id !== node.id || draggedPageId === null) {
			clearDragState();
			return;
		}

		const draggedPage = data.activePages?.find((page) => page.id === draggedPageId);
		if (!draggedPage) {
			clearDragState();
			return;
		}

		const placement = dropTarget.placement;
		const targetSiblings = (data.activePages || [])
			.filter((page) => page.parentId === node.parentId && page.id !== draggedPage.id)
			.sort((a, b) => a.position - b.position);
		const targetIndex = targetSiblings.findIndex((page) => page.id === node.id);
		const parentId = placement === 'inside' ? node.id : node.parentId;
		const position = placement === 'inside'
			? (data.activePages || []).filter((page) => page.parentId === node.id && page.id !== draggedPage.id).length
			: targetIndex + (placement === 'after' ? 1 : 0);

		try {
			const formData = new FormData();
			formData.set('id', String(draggedPage.id));
			formData.set('parentId', parentId === null ? 'null' : String(parentId));
			formData.set('position', String(position));
			formData.set('expectedVersion', String(draggedPage.version));
			const response = await fetch('/?/move', { method: 'POST', body: formData });
			if (response.ok) {
				if (placement === 'inside') {
					const nextExpandedNodes = new Set(expandedNodes).add(node.id);
					expandedNodes = nextExpandedNodes;
					persistExpandedNodes(nextExpandedNodes);
				}
				await invalidateAll();
			}
		} finally {
			clearDragState();
		}
	}

</script>

<svelte:head>
	<meta name="theme-color" content={isDarkMode ? '#191919' : '#ffffff'} />
</svelte:head>

	{#if isAuthRoute}
		<div class="auth-route-shell">
			{@render children()}
		</div>
	{:else}

	<div
	class="app-container" 
	class:sidebar-closed={!isSidebarOpen} 
	class:mobile={isMobile} 
	style:--mobile-viewport-height={mobileViewportHeight === null ? null : `${mobileViewportHeight}px`}
	style:--mobile-viewport-top={mobileViewportTop === null ? null : `${mobileViewportTop}px`}
	style:--sidebar-width="{sidebarWidth}px"
	style:--editor-font-size="{editorTextSize}px"
	style:--editor-font-scale="{editorTextSize / 16}"
	use:sidebarGesture={{ enabled: isMobile, open: isSidebarOpen, onOpenChange: (open) => isSidebarOpen = open }}
>
	{#if updated.current && !clientUpdateDismissed}
		<div class="client-update-notice" role="status">
			<span>Aporia has been updated. Refresh to see the changes.</span>
			<button type="button" disabled={refreshingClient} onclick={refreshClient}>{refreshingClient ? 'Refreshing…' : 'Refresh'}</button>
			<button type="button" class="client-update-dismiss" aria-label="Dismiss refresh notice" onclick={() => clientUpdateDismissed = true}><X size={18} /></button>
		</div>
	{/if}
	<!-- Sidebar -->
	<aside class="sidebar">
		<div class="sidebar-header">
			{#if isSidebarSearchVisible}
				<div class="sidebar-search-container sidebar-header-search" bind:this={searchContainerEl}>
					<div class="sidebar-search-input-wrapper">
						<Search size={16} class="sidebar-search-icon" />
						<input
							bind:this={sidebarSearchInputEl}
							type="text"
							placeholder="Search..."
							bind:value={searchQuery}
							oninput={handleSearchInput}
							onkeydown={handleSearchKeydown}
							onfocus={() => isSearchOpen = true}
							onclick={(e) => e.stopPropagation()}
						/>
						<button type="button" class="sidebar-search-close" onclick={closeSidebarSearch} title="Close search" aria-label="Close search"><X size={18} /></button>
					</div>

					{#if isSearchOpen && searchResults.length > 0}
						<div class="sidebar-search-results">
							{#each searchResults as result, idx}
								<a
									href="/{result.id}?highlight={encodeURIComponent(searchQuery)}"
									class="sidebar-search-result-item"
									class:focused={idx === searchFocusedIndex}
									onclick={() => { isSearchOpen = false; }}
								>
									<span class="sidebar-result-icon">
										<PageIcon icon={result.icon} color={result.iconColor} size={14} />
									</span>
									<div class="sidebar-result-body">
										<span class="sidebar-result-title">{result.title}</span>
										{#if result.snippet}
											<span class="sidebar-result-snippet">{@html result.snippet}</span>
										{/if}
									</div>
								</a>
							{/each}
						</div>
					{/if}
				</div>
			{:else}
				<div class="user-workspace">
					<img src="/aporia-logo.svg" alt="Aporia Logo" class="workspace-logo" />
					<span class="workspace-name">Aporia</span>
				</div>
				<button type="button" class="icon-btn sidebar-search-toggle" onclick={showSidebarSearch} title="Search pages" aria-label="Search pages">
					<Search size={17} />
				</button>
			{/if}
		</div>

		<!-- Page list -->
		<div class="sidebar-nav">
			{#if isMobile}
				<span id="phone-page-options-hint" hidden>Press and hold for page options, or press Shift+F10.</span>
			{/if}
			<div class="pages-list">
				{#each pageTree as pageNode (pageNode.id)}
					{@render renderNode(pageNode, 0)}
				{/each}
				
				{#if pageTree.length === 0}
					<div class="empty-tree-message">No pages created yet. Click the "+" to start.</div>
				{/if}
			</div>
		</div>


		<!-- Trash & Export -->
		<div class="sidebar-footer">
			{#if updateStatus?.status === 'available'}
				<button type="button" class="update-notice" onclick={openUpdateDialog}><Bell size={18} aria-hidden="true" /><span>Update available</span></button>
			{/if}
			<div class="footer-row">
				<button type="button" class="sidebar-profile" onclick={() => {
					isSettingsOpen = !isSettingsOpen;
					isEditorTextSizeOpen = false;
					isTrashOpen = false;
					if (isMobile) isSidebarOpen = false;
				}} aria-label="Settings" aria-pressed={isSettingsOpen} title="Settings">
					<span class="sidebar-profile-avatar" aria-hidden="true">{(data.username?.trim().split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part) => [...part][0]).join('') || 'A').toUpperCase()}</span>
					<span class="sidebar-profile-settings" aria-hidden="true"><Settings size={10} strokeWidth={2} /></span>
				</button>
				<div class="footer-left-actions">
					<button
						class="footer-icon-btn"
						onclick={() => {
							isTrashOpen = !isTrashOpen;
							if (isTrashOpen) { clearTimeout(cleanupMessageTimer); cleanupMessage = ''; void refreshUnusedUploadCount(); }
							isSettingsOpen = false;
							isEditorTextSizeOpen = false;
							if (isMobile) isSidebarOpen = false;
						}}
						title="Trash Bin"
					>
						<Trash2 size={18} />
						{#if data.trashPages && data.trashPages.length > 0}
							<span class="trash-badge-bubble">{data.trashPages.length}</span>
						{/if}
					</button>
				</div>
				<div class="footer-right-actions">
					<div class="editor-text-size-menu" bind:this={editorTextSizeMenuEl}>
						<button
							class="footer-icon-btn text-size-trigger"
							class:active={isEditorTextSizeOpen}
							disabled={!currentPageId}
							onclick={() => {
								isEditorTextSizeOpen = !isEditorTextSizeOpen;
							}}
							title={currentPageId ? 'Editor text size' : 'Open a page to change editor text size'}
							aria-label="Editor text size"
						>
							<Type size={20} />
						</button>
						{#if isEditorTextSizeOpen && currentPageId}
							<div class="text-size-popover" role="group" aria-label="Editor text size">
								<span class="text-size-popover-title">Text size</span>
								{#each editorTextSizeOptions as option}
									<button
										type="button"
										class="text-size-option"
										class:active={editorTextSize === option.value}
										aria-pressed={editorTextSize === option.value}
										onclick={() => { setEditorTextSize(option.value); isEditorTextSizeOpen = false; }}
									>
										<span style="font-size: {Math.max(13, option.value - 1)}px;">A</span>
										<span>{option.label}</span>
									</button>
								{/each}
							</div>
						{/if}
					</div>
					{#if !isMobile}
						<button
							type="button"
							class="footer-icon-btn full-width-trigger"
							class:active={isCurrentPageFullWidth}
							disabled={!currentPageId || isFullWidthRequestInFlight}
							aria-pressed={isCurrentPageFullWidth}
							onclick={toggleFullWidth}
							title={isCurrentPageFullWidth ? 'Use centered width' : 'Use full width'}
							aria-label={isCurrentPageFullWidth ? 'Use centered width' : 'Use full width'}
						>
							<Maximize2 size={18} />
						</button>
					{/if}
				</div>
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
				<div class="sidebar-create-page-menu" role="group" aria-label="Page creation" bind:this={createPageMenuEl} onkeydown={(event) => { if (event.key === 'Escape' && isCreatePageMenuOpen) { isCreatePageMenuOpen = false; (createPageMenuEl?.querySelector('.footer-icon-btn') as HTMLButtonElement | null)?.focus(); } }}>
					<button type="button" class="footer-icon-btn" title="Create new page" aria-label="Create new page" aria-expanded={isCreatePageMenuOpen} onclick={() => { isCreatePageMenuOpen = !isCreatePageMenuOpen; }}>
						<Plus size={18} />
					</button>
					{#if isCreatePageMenuOpen}
						<div class="create-page-popover" role="group" aria-label="Create a page">
							<form method="POST" action="/?/create" use:enhance={sidebarCreateNavigation.enhance}>
								<button type="submit" class="create-page-option"><FileText size={16} /> <span>Page</span></button>
							</form>
							<form method="POST" action="/?/create" use:enhance={sidebarCreateNavigation.enhance}>
								<input type="hidden" name="pageType" value="todo" />
								<button type="submit" class="create-page-option"><CheckSquare size={16} /> <span>To-do page</span></button>
							</form>
						</div>
					{/if}
				</div>
			</div>
		</div>


		<!-- Resizer handle -->
		{#if !isMobile}
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div 
				class="sidebar-resizer" 
				class:resizing={isResizing}
				onmousedown={startResizing}
			></div>
		{/if}
	</aside>

	{#if activeLinkShare}
		<div class="notion-import-modal-backdrop share-link-backdrop" role="presentation">
			<div class="notion-import-modal share-link-dialog" role="dialog" aria-modal="true" aria-labelledby="share-link-title">
				<div class="notion-import-modal-header">
					<div>
						<h2 id="share-link-title">
							{activeLinkShare.images?.length ? `Add ${sharedItemsLabel(activeLinkShare)} to a page` : activeLinkShare.url ? 'Add link to a page' : 'Add text to a page'}
						</h2>
						<p class="share-link-url">
							{activeLinkShare.url || (activeLinkShare.images?.length === 1
								? activeLinkShare.images[0].name
								: activeLinkShare.images?.length ? sharedItemsLabel(activeLinkShare) : activeLinkShare.text || activeLinkShare.title)}
						</p>
					</div>
				</div>

				{#if activeLinkShare.url && !activeLinkShare.images?.length}
					<label class="share-link-label" for="share-link-bookmark-title">Link title</label>
					<input
						id="share-link-bookmark-title"
						class="share-link-input"
						maxlength="160"
						bind:value={shareLinkTitle}
						disabled={isSavingSharedItem || isUnlockingSharePage}
					/>
				{/if}

				<div class="share-target-list" role="listbox" aria-label="Aporia pages">
					{#each sharePageOptions as option (option.page.id)}
						<button
							type="button"
							role="option"
							aria-selected={shareTargetPageId === option.page.id}
							class="share-target-option"
							class:selected={shareTargetPageId === option.page.id}
							style={`padding-left:${14 + Math.min(option.depth, 5) * 16}px`}
							disabled={isSavingSharedItem || isUnlockingSharePage}
							aria-label={`${option.page.title}${option.page.isLocked ? ', locked' : ''}`}
							onclick={() => { shareTargetPageId = option.page.id; shareTargetError = ''; }}
						>
							<PageIcon icon={option.page.icon} color={option.page.iconColor} size={20} />
							<span class="share-target-option-title">{option.page.title}</span>
							{#if option.page.isLocked}<Lock size={14} aria-hidden="true" />{/if}
							{#if shareTargetPageId === option.page.id}<span aria-hidden="true">✓</span>{/if}
						</button>
					{:else}
						<p class="share-target-empty">No pages available.</p>
					{/each}
				</div>

				{#if shareTargetError}
					<p class="notion-import-modal-error" role="alert">{shareTargetError}</p>
				{/if}
				<div class="share-link-actions">
					<button type="button" class="share-link-discard" disabled={isSavingSharedItem || isUnlockingSharePage} onclick={() => activeLinkShare && finishNativeShare(activeLinkShare, true)}>
						Discard
					</button>
					<button
						type="button"
						class="share-link-add"
						disabled={!selectedSharePage || isSavingSharedItem || isUnlockingSharePage}
						onclick={() => selectedSharePage?.isLocked ? unlockSharePage() : activeLinkShare?.images?.length ? addSharedFilesToPage() : addSharedContentToPage()}
					>
						{isUnlockingSharePage ? 'Unlocking…' : isSavingSharedItem
							? 'Adding…'
							: selectedSharePage?.isLocked ? 'Unlock page' : activeLinkShare.images?.length
								? `Add ${sharedItemsLabel(activeLinkShare)}`
									: activeLinkShare.url ? 'Add link' : 'Add text'}
					</button>
				</div>
			</div>
		</div>
	{/if}

	<dialog class="update-dialog" bind:this={updateDialog} aria-labelledby="update-dialog-title" onclose={() => updateDialogTrigger?.focus()} onclick={(event) => {
		const bounds = event.currentTarget.getBoundingClientRect();
		if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
	}}>
		<div class="notion-import-modal-header update-dialog-header">
			<h2 id="update-dialog-title" class="update-status" aria-live="polite">
				{#if !checkingUpdates && updateStatus?.status === 'available'}<span class="update-status-icon"><Bell size={16} aria-hidden="true" /></span>{/if}
				<span class:status-up-to-date={!checkingUpdates && updateStatus?.status === 'up-to-date'} class:status-available={!checkingUpdates && updateStatus?.status === 'available'}>{checkingUpdates ? 'Checking for updates…' : updateStatus?.status === 'available' ? 'Aporia update available' : updateStatus?.status === 'up-to-date' ? 'Aporia is up to date' : updateStatus?.status === 'no-release' ? 'Build information unavailable' : updateStatus?.status === 'error' ? 'Could not check for updates' : 'Checking for updates…'}</span>
			</h2>
			<button type="button" class="notion-import-modal-close" onclick={() => updateDialog?.close()} aria-label="Close update information">×</button>
		</div>
		{#if !checkingUpdates && updateStatus?.status === 'available'}
			<div class="update-details">
				<div class="update-links">
					<a href={updateStatus.releaseUrl ?? 'https://github.com/kinanqazan/aporia/commits/main'} target="_blank" rel="noopener noreferrer">View changes</a>
					<a href="https://github.com/kinanqazan/aporia#updating-aporia" target="_blank" rel="noopener noreferrer">How to update</a>
				</div>
			</div>
		{/if}
		{#if updateStatus?.status === 'error' && !checkingUpdates}
			<button type="button" class="settings-action" onclick={() => refreshUpdateStatus(true)}><RotateCcw size={16} /><span>Try again</span></button>
		{/if}
	</dialog>

	{#if notionImportDialogOpen}
		<div class="notion-import-modal-backdrop" role="presentation">
			<div class="notion-import-modal" role="dialog" aria-modal="true" aria-labelledby="notion-import-modal-title">
				<div class="notion-import-modal-header">
					<div>
						<h2 id="notion-import-modal-title">Import from Notion</h2>
						<p>Choose a Notion HTML, Markdown, CSV, or ZIP export. CSV files and Markdown tables are imported as editable databases.</p>
					</div>
					<button type="button" class="notion-import-modal-close" onclick={() => notionImportDialogOpen = false} aria-label="Close import dialog">×</button>
				</div>

				{#if isNotionPreviewInProgress}
					<p class="notion-import-modal-status">Reading Notion export…</p>
				{:else if isNotionImportInProgress}
					<p class="notion-import-modal-status">Importing pages…</p>
				{:else if notionImportError}
					<p class="notion-import-modal-error">{notionImportError}</p>
					{#if notionImportPreview && notionImportFile}
						<button type="button" class="settings-action notion-import-confirm" onclick={applyNotionImport}>
							<FileUp size={16} />
							<span>Retry import</span>
						</button>
					{/if}
				{:else if notionImportMessage}
					<p class="notion-import-modal-success">{notionImportMessage}</p>
				{:else if notionImportPreview}
					<div class="notion-import-modal-preview">
						{#if notionImportPreview.databaseCount > 0}
							<p>{notionImportPreview.databaseCount} database{notionImportPreview.databaseCount === 1 ? '' : 's'} will be imported as editable tables.</p>
						{/if}
						<p>{notionImportPreview.pageCount} page{notionImportPreview.pageCount === 1 ? '' : 's'} · {notionImportPreview.imageCount} image{notionImportPreview.imageCount === 1 ? '' : 's'} imported{notionImportPreview.remoteImageCount > 0 ? ` · ${notionImportPreview.remoteImageCount} external` : ''}{notionImportPreview.skippedImageCount > 0 ? ` · ${notionImportPreview.skippedImageCount} skipped` : ''}</p>
						{#each notionImportPreview.warnings as warning}
							<span class="notion-import-warning">{warning}</span>
						{/each}
						<button type="button" class="settings-action notion-import-confirm" onclick={applyNotionImport}>
							<FileUp size={16} />
							<span>Import pages</span>
						</button>
					</div>
				{:else}
					<p class="notion-import-modal-error">Choose an HTML, Markdown, CSV, or ZIP file to begin.</p>
				{/if}
			</div>
		</div>
	{/if}

	{#if pendingPageDelete}
		<div class="page-delete-confirmation-backdrop">
			<div
				class="page-delete-confirmation-dialog"
				role="alertdialog"
				aria-modal="true"
				aria-labelledby="page-delete-confirmation-title"
				aria-describedby="page-delete-confirmation-description"
				tabindex="-1"
				onkeydown={(event) => {
					if (event.key === 'Escape') {
						event.preventDefault();
						event.stopPropagation();
						closePageDeleteConfirmation();
						return;
					}
					if (event.key === 'Tab') {
						const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
						const firstButton = buttons[0];
						const lastButton = buttons[buttons.length - 1];
						if (event.shiftKey && document.activeElement === firstButton) {
							event.preventDefault();
							lastButton?.focus();
						} else if (!event.shiftKey && document.activeElement === lastButton) {
							event.preventDefault();
							firstButton?.focus();
						}
					}
				}}
			>
				<h2 id="page-delete-confirmation-title">Move page to trash?</h2>
				<p id="page-delete-confirmation-description">
					Move “{pendingPageDelete.title}” and its subpages to Trash? You can restore them later.
				</p>
				<div class="page-delete-confirmation-actions">
					<button bind:this={pageDeleteCancelButton} type="button" class="page-delete-cancel" onclick={closePageDeleteConfirmation}>No</button>
					<form method="POST" action="/?/trash" use:enhance={() => { pendingPageDelete = null; openMenuPageId = null; }}>
						<input type="hidden" name="id" value={pendingPageDelete.id} />
						<input type="hidden" name="expectedVersion" value={pendingPageDelete.version} />
						{#if isCurrentPageInSubtree(pendingPageDelete.id)}
							<input type="hidden" name="returnToWorkspace" value="true" />
						{/if}
						<button type="submit" class="page-delete-confirm">Yes</button>
					</form>
				</div>
			</div>
		</div>
	{/if}

	{#if pendingTrashAction}
		<div class="page-delete-confirmation-backdrop">
			<div class="page-delete-confirmation-dialog" role="alertdialog" aria-modal="true" aria-labelledby="trash-confirm-title" aria-describedby="trash-confirm-description" tabindex="-1" onkeydown={(event) => {
				if (event.key === 'Escape' && !isEmptyTrashInProgress) { event.preventDefault(); event.stopPropagation(); closeTrashConfirmation(); }
				if (event.key === 'Tab') {
					const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
					const first = buttons[0];
					const last = buttons[buttons.length - 1];
					if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
					else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
				}
			}}>
				<h2 id="trash-confirm-title">{pendingTrashAction === 'empty' ? 'Empty trash?' : 'Clean unused uploads?'}</h2>
				<p id="trash-confirm-description">This cannot be undone.</p>
				<div class="page-delete-confirmation-actions">
					<button bind:this={trashConfirmCancelButton} type="button" class="page-delete-cancel" disabled={isEmptyTrashInProgress} onclick={closeTrashConfirmation}>Cancel</button>
					{#if pendingTrashAction === 'empty'}
						<form method="POST" action="/?/emptyTrash" use:enhance={() => {
							isEmptyTrashInProgress = true;
							return async ({ update }) => {
								try { await update(); void refreshUnusedUploadCount(); }
								finally { isEmptyTrashInProgress = false; closeTrashConfirmation(); }
							};
						}}>
							<button type="submit" class="page-delete-confirm" disabled={isEmptyTrashInProgress}>Delete</button>
						</form>
					{:else}
						<button type="button" class="page-delete-confirm" onclick={() => { closeTrashConfirmation(); void cleanUnusedUploads(); }}>Delete</button>
					{/if}
				</div>
			</div>
		</div>
	{/if}

	<!-- Mobile Overlay -->
	{#if isMobile}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="mobile-overlay" onclick={() => isSidebarOpen = false}></div>
	{/if}

	<!-- Main Canvas Area -->
	<main class="main-content" class:utility-view={isSettingsOpen || isTrashOpen}>
		<!-- Trash view -->
		{#if isTrashOpen}
			<div class="trash-panel">
				<div class="trash-panel-header">
					<button type="button" class="utility-menu-btn" onclick={() => isSidebarOpen = !isSidebarOpen} aria-label="Toggle sidebar"><Menu size={20} /></button>
					<span>Trash Bin</span>
				</div>
				<div class="trash-list">
					{#each data.trashPages || [] as trashPage}
						<div class="trash-item">
							<span class="trash-item-emoji">
								<PageIcon icon={trashPage.icon} color={trashPage.iconColor} size={18} />
							</span>
							<span class="trash-item-title" title={trashPage.title}>{trashPage.title}</span>
							<div class="trash-item-actions">
								<form method="POST" action="/?/restore" use:enhance={() => async ({ update }) => { await update(); void refreshUnusedUploadCount(); }}>
									<input type="hidden" name="id" value={trashPage.id} />
					<input type="hidden" name="expectedVersion" value={trashPage.version} />
									<button type="submit" class="trash-action-btn" title="Restore Page">
										<RotateCcw size={12} />
									</button>
								</form>
								<form method="POST" action="/?/delete" use:enhance={() => async ({ update }) => { await update(); void refreshUnusedUploadCount(); }}>
									<input type="hidden" name="id" value={trashPage.id} />
									<button type="submit" class="trash-action-btn delete-perm" title="Delete permanently">
										<Trash size={12} />
									</button>
								</form>
							</div>
						</div>
					{:else}
						<div class="empty-trash-message">Trash is empty</div>
					{/each}
				</div>
				<div class="trash-panel-footer">
					<button type="button" class="trash-cleanup-btn empty-trash-btn" disabled={!data.trashPages?.length || isEmptyTrashInProgress} onclick={(event) => { trashActionTrigger = event.currentTarget; pendingTrashAction = 'empty'; }}><Trash2 size={18} /><span>Empty trash</span><span class="unused-upload-count">{data.trashPages?.length ?? 0}</span></button>
					<button class="trash-cleanup-btn unused-cleanup-btn" disabled={isCleanupInProgress || isCountingUnusedUploads || unusedUploadCount === 0} onclick={(event) => { trashActionTrigger = event.currentTarget; pendingTrashAction = 'uploads'; }} title="Count based on saved pages">
						<Trash size={18} />
						<span>{isCleanupInProgress ? 'Cleaning unused uploads…' : 'Clean unused uploads'}</span>
						{#if unusedUploadCount !== null}<span class="unused-upload-count">{unusedUploadCount}</span>{:else if isCountingUnusedUploads}<span class="unused-upload-count">…</span>{/if}
					</button>
					{#if unusedUploadCountError}<p class="trash-cleanup-message">{unusedUploadCountError} <button type="button" class="count-retry" onclick={refreshUnusedUploadCount}>Retry</button></p>{/if}
					{#if cleanupMessage}
						<p class="trash-cleanup-message" class:cleanup-toast={cleanupMessageIsSuccess} role="status">{cleanupMessage}</p>
					{/if}
				</div>
			</div>
		{/if}

		{#if isSettingsOpen}
			<div class="settings-panel" aria-label="Settings">
				<div class="settings-panel-header">
					<button type="button" class="utility-menu-btn" onclick={() => isSidebarOpen = !isSidebarOpen} aria-label="Toggle sidebar"><Menu size={20} /></button>
					<div class="settings-panel-heading">
						<span class="settings-panel-title">Settings</span>
					</div>
				</div>

				<div class="settings-section settings-appearance">
					<button type="button" class="settings-action" onclick={toggleTheme}>
						<span class="theme-icon theme-icon-light-mode" aria-hidden="true"><Moon size={18} /></span>
						<span class="theme-icon theme-icon-dark-mode" aria-hidden="true"><Sun size={18} /></span>
						<span>{isDarkMode ? 'Use light mode' : 'Use dark mode'}</span>
					</button>
				</div>

				<div class="settings-page-options">
				<div class="settings-section">
					<span class="settings-section-title">Startup</span>
					<form method="POST" action="/?/startupPage" class="default-page-setting" use:enhance={() => {
						isSavingStartupPage = true;
						isStartupPageMenuOpen = false;
						startupPageError = '';
						return async ({ result, update }) => {
							await update();
							if (result.type !== 'success') startupPageError = 'Could not save the startup page. Please try again.';
							isSavingStartupPage = false;
						};
					}}>
						<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
						<details class="startup-page-select" bind:this={startupPageMenuEl} bind:open={isStartupPageMenuOpen} onkeydown={(event) => {
							if (event.key === 'Escape' && isStartupPageMenuOpen) {
								event.preventDefault();
								isStartupPageMenuOpen = false;
								event.currentTarget.querySelector('summary')?.focus();
							}
						}}>
							<summary aria-label="Startup page" aria-disabled={isSavingStartupPage} onclick={(event) => { if (isSavingStartupPage) event.preventDefault(); else if (!isStartupPageMenuOpen) isSharePageMenuOpen = false; }}>
								<span>{startupPageSelection === 'first' ? 'First page' : startupPageSelection === 'last' ? 'Last opened page' : sharePageOptions.find((option) => `page:${option.page.id}` === startupPageSelection)?.page.title ?? 'First page'}</span>
								<ChevronDown size={16} aria-hidden="true" />
							</summary>
							<div class="startup-page-options" aria-label="Startup page options">
								<button type="submit" name="startupPage" value="first" aria-label="First page" aria-pressed={startupPageSelection === 'first'} disabled={isSavingStartupPage}>First page</button>
								<button type="submit" name="startupPage" value="last" aria-label="Last opened page" aria-pressed={startupPageSelection === 'last'} disabled={isSavingStartupPage}>Last opened page</button>
								<hr />
								{#each sharePageOptions as option (option.page.id)}
									<button type="submit" name="startupPage" value={`page:${option.page.id}`} aria-label={option.page.title} aria-pressed={startupPageSelection === `page:${option.page.id}`}
										style:padding-left={`${10 + Math.min(option.depth, 5) * 12}px`} disabled={isSavingStartupPage}>{option.page.title}</button>
								{/each}
							</div>
						</details>
						{#if startupPageError}<span class="default-page-error" role="alert">{startupPageError}</span>{/if}
					</form>
				</div>


				<div class="settings-section">
					<span class="settings-section-title">Sharing</span>
					<div class="default-page-setting">
						<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
						<details class="startup-page-select" bind:this={sharePageMenuEl} bind:open={isSharePageMenuOpen} onkeydown={(event) => {
							if (event.key === 'Escape' && isSharePageMenuOpen) {
								event.preventDefault();
								isSharePageMenuOpen = false;
								event.currentTarget.querySelector('summary')?.focus();
							}
						}}>
							<summary aria-label="Default sharing page" aria-disabled={isSavingSharePage} onclick={(event) => { if (isSavingSharePage) event.preventDefault(); else if (!isSharePageMenuOpen) isStartupPageMenuOpen = false; }}>
								<span>{sharePageOptions.find((option) => option.page.id === data.defaultSharePageId)?.page.title ?? 'Current page'}</span>
								<ChevronDown size={16} aria-hidden="true" />
							</summary>
							<div class="startup-page-options" aria-label="Default sharing page options">
								<button type="button" aria-pressed={!data.defaultSharePageId} disabled={isSavingSharePage} onclick={() => saveDefaultSharePage('')}>Current page</button>
								<hr />
								{#each sharePageOptions as option (option.page.id)}
									<button type="button" aria-pressed={data.defaultSharePageId === option.page.id} style:padding-left={`${10 + Math.min(option.depth, 5) * 12}px`} disabled={isSavingSharePage} onclick={() => saveDefaultSharePage(option.page.id)}>{option.page.title}</button>
								{/each}
							</div>
						</details>
						{#if sharePageSettingError}<span class="default-page-error" role="alert">{sharePageSettingError}</span>{/if}
					</div>
				</div>
				</div>

				{#if isNativeAndroidApp}
					<div class="settings-section">
						<span class="settings-section-title">App</span>
						<a
							href="aporia-native://change-server"
							class="settings-action"
							onclick={() => isSettingsOpen = false}
						>
							<Settings size={16} />
							<span>Change server address</span>
						</a>
					</div>
				{/if}

				<div class="settings-section">
					<span class="settings-section-title">Backup &amp; Export</span>
					<a href="/api/backup/export" download class="settings-action" onclick={() => isSettingsOpen = false}>
						<Archive size={16} />
						<span>Backup workspace</span>
					</a>
					<input
						bind:this={backupRestoreInput}
						class="notion-import-input"
						type="file"
						accept=".zip,.aporia.zip,application/zip"
						onchange={selectBackupRestore}
					/>
					<button class="settings-action" disabled={isBackupRestoring} onclick={() => backupRestoreInput?.click()}>
						<RotateCcw size={16} />
						<span>{isBackupRestoring ? 'Restoring backup…' : 'Restore backup'}</span>
					</button>
					{#if currentPageId}
						<a href="/api/export?id={currentPageId}" download class="settings-action" onclick={() => isSettingsOpen = false}>
							<FileDown size={16} />
							<span>Export current page (MD)</span>
						</a>
					{/if}
					<a href="/api/export?all=true" download class="settings-action" onclick={() => isSettingsOpen = false}>
						<Download size={16} />
						<span>Export workspace (MD)</span>
					</a>
					<input
						bind:this={notionImportInput}
						class="notion-import-input"
						type="file"
						accept=".zip,.html,.htm,.md,.markdown,.csv,application/zip,application/x-zip-compressed,text/html,text/markdown,text/csv"
						onchange={selectNotionImport}
					/>
					<button class="settings-action" disabled={isNotionPreviewInProgress || isNotionImportInProgress} onclick={() => notionImportInput?.click()}>
						<FileUp size={16} />
						<span>{isNotionPreviewInProgress ? 'Reading Notion export…' : 'Import from Notion'}</span>
					</button>
				</div>

				<div class="settings-section settings-account-section">
					<span class="settings-section-title">Account</span>
					<a href="/change-password" class="settings-action" onclick={() => isSettingsOpen = false}>
						<Lock size={16} />
						<span>Change password</span>
					</a>
					<form method="POST" action="/logout">
						<button type="submit" class="settings-action">
							<LogOut size={16} />
							<span>Log out</span>
						</button>
					</form>
					<form method="POST" action="/logout-all">
						<button type="submit" class="settings-action settings-danger">
							<LogOut size={16} />
							<span>Log out all devices</span>
						</button>
					</form>
				</div>
				{#if data.serverUpdatesEnabled}
					<div class="settings-section">
						<button type="button" class="settings-action" onclick={openUpdateDialog}><RotateCcw size={16} /><span>Check for updates</span></button>
					</div>
				{/if}
			</div>
		{/if}

		<!-- Header -->
		<header class="header" inert={isSettingsOpen || isTrashOpen}>
			<div class="left-controls">
				<button class="icon-btn menu-btn floating-control-pill" onclick={toggleSidebar} title="Open sidebar">
					<Menu size={isMobile ? 26 : 19} />
				</button>
				{#if !isMobile}
					<div class="breadcrumbs">
						{#if currentPageId}
							{#each breadcrumbs as crumb, i}
								{#if i > 0}
									<span class="breadcrumb-separator">/</span>
								{/if}
								{#if i === breadcrumbs.length - 1}
									<span class="breadcrumb-item active">
										<span class="breadcrumb-icon">
											<PageIcon icon={crumb.icon} color={crumb.iconColor} size={17} />
										</span>
										<span>{crumb.title || 'Untitled'}</span>
									</span>
								{:else}
									<a href="/{crumb.id}" class="breadcrumb-item link">
										<span class="breadcrumb-icon">
											<PageIcon icon={crumb.icon} color={crumb.iconColor} size={17} />
										</span>
										<span>{crumb.title || 'Untitled'}</span>
									</a>
								{/if}
							{/each}
						{:else}
							<span class="breadcrumb-item active">Workspace</span>
						{/if}
					</div>
				{/if}
			</div>


		</header>

		<!-- Canvas Area -->
		<div class="canvas-wrapper" inert={isSettingsOpen || isTrashOpen}>
			<div class="canvas" class:full-width={isCurrentPageFullWidth} bind:this={canvasEl}>
				{@render children()}
			</div>
		</div>
</main>
</div>
{/if}



<!-- Snippet: Recursive Node rendering -->
{#snippet renderNode(node: SidebarPage & { version: string; children?: any[] }, depth: number)}
	<div class="page-tree-node">
		<!-- Page item row container -->
		<div 
			class="page-item-row" 
			role="treeitem"
			aria-selected={currentPageId === node.id}
			tabindex="-1"
			class:active={currentPageId === node.id}
			class:sidebar-title={sidebarFolderPageIds.has(node.id)}
			style:--page-highlight-indent="{depth * 4}px"
			class:dragging={draggedPageId === node.id}
			class:drop-before={dropTarget?.id === node.id && dropTarget?.placement === 'before'}
			class:drop-inside={dropTarget?.id === node.id && dropTarget?.placement === 'inside'}
			class:drop-after={dropTarget?.id === node.id && dropTarget?.placement === 'after'}
			draggable={!isMobile && editingPageId !== node.id}
			use:pageLongPress={{ enabled: isMobile && editingPageId !== node.id, onOpen: (row) => openMobilePageMenu(node.id, row) }}
			ondragstart={(event) => handleDragStart(event, node)}
			ondragover={(event) => handleDragOver(event, node)}
			ondrop={(event) => handleDrop(event, node)}
			ondragend={clearDragState}
		>
			<!-- Overlapping Emoji / Chevron symbol slot -->
			{#if !sidebarFolderPageIds.has(node.id) || editingPageId === node.id}
			<div class="page-symbol-slot" class:has-children={node.children && node.children.length > 0}>
				{#if node.children && node.children.length > 0}
					<span class="page-emoji">
						<PageIcon icon={node.icon} color={node.iconColor} size={isMobile ? 22 : 20} />
					</span>
				{:else}
					<span class="page-emoji">
						<PageIcon icon={node.icon} color={node.iconColor} size={isMobile ? 22 : 20} />
					</span>
				{/if}
			</div>
			{/if}

			{#if editingPageId === node.id}
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
				<form 
					method="POST" 
					action="/?/rename" 
					use:enhance={() => {
						editingPageId = null;
					}}
					class="inline-rename-form"
					onclick={(e) => e.stopPropagation()}
				>
					<input type="hidden" name="id" value={node.id} />
					<input type="hidden" name="expectedVersion" value={node.version} />
					<input 
						type="text" 
						name="title" 
						bind:value={editingTitleText} 
						onblur={(e) => {
							if (editingTitleText.trim() !== '' && editingTitleText !== node.title) {
								e.currentTarget.form?.requestSubmit();
							} else {
								cancelEditingTitle();
							}
						}}
						onkeydown={(e) => e.key === 'Escape' && cancelEditingTitle()}
						class="inline-rename-input"
						use:focusOnMount
					/>
				</form>
			{:else if sidebarFolderPageIds.has(node.id)}
				<button type="button" class="page-item-link sidebar-folder-toggle"
					style:--title-color={data.sidebarTitleColors?.[node.id] ? `color-mix(in srgb, ${data.sidebarTitleColors[node.id]} 65%, var(--text-muted))` : undefined}
					aria-expanded={expandedNodes.has(node.id)}
					aria-describedby={isMobile ? 'phone-page-options-hint' : undefined}
					onclick={(event) => toggleNodeExpand(node.id, event)}>
					<span class="page-title">{node.title}</span>
					<span class="folder-chevron">{#if expandedNodes.has(node.id)}<ChevronDown size={16} />{:else}<ChevronRight size={16} />{/if}</span>
				</button>
			{:else}
				<!-- Clickable link containing text title -->
				<a href="/{node.id}" class="page-item-link" aria-describedby={isMobile ? 'phone-page-options-hint' : undefined} onclick={(event) => {
					if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
					if (isMobile) isSidebarOpen = false;
					isSettingsOpen = false;
					isTrashOpen = false;
				}}>
					<span class="page-title">{node.title}</span>
				</a>
			{/if}

			<!-- Gutter Actions (Hover states) -->
			<div class="page-actions-gutter" class:menu-open={openMenuPageId === node.id} class:menu-above={isMobile && isPageMenuAbove}>
				{#if !isMobile}
					<button class="gutter-action-btn" title="Options" onclick={(e) => { e.stopPropagation(); openMenuPageId = openMenuPageId === node.id ? null : node.id; }}>
						<MoreHorizontal size={18} />
					</button>
				{/if}
				
				{#if openMenuPageId === node.id}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div class="page-options-dropdown" style:max-height={isMobile ? `${pageMenuMaxHeight}px` : undefined} onclick={(e) => e.stopPropagation()} onkeydown={(event) => {
						if (event.key !== 'Escape') return;
						event.preventDefault();
						event.stopPropagation();
						if (colorPickerPageId === node.id) { colorPickerPageId = null; return; }
						openMenuPageId = null;
						event.currentTarget.closest('.page-item-row')?.querySelector<HTMLElement>('.page-item-link')?.focus();
					}}>
						{#if colorPickerPageId === node.id}
							<button type="button" class="dropdown-action-btn" onclick={() => { colorPickerPageId = null; }}>
								<ArrowLeft size={isMobile ? 18 : 14} /> <span>Title color</span>
							</button>
							<form method="POST" action="/?/sidebarTitleColor" class="title-color-picker" use:enhance={() => {
								return async ({ result, update }) => {
									if (result.type === 'success') openMenuPageId = null;
									await update();
								};
							}}>
								<input type="hidden" name="id" value={node.id} />
								<div class="title-color-options" role="group" aria-label="Title color">
									{#each ICON_COLORS as color}
										<button type="submit" name="color" value={color.value ?? 'default'}
											class="title-color-option" title={color.label} aria-label={color.label}
											aria-pressed={(data.sidebarTitleColors?.[node.id] ?? null) === color.value}>
												<span style:background={color.value ? `color-mix(in srgb, ${color.value} 65%, var(--text-muted))` : 'var(--text-muted)'}></span>
										</button>
									{/each}
								</div>
							</form>
						{:else}
							{#if sidebarFolderPageIds.has(node.id)}
								<a href="/{node.id}" class="dropdown-action-btn" onclick={() => { openMenuPageId = null; if (isMobile) isSidebarOpen = false; isSettingsOpen = false; isTrashOpen = false; }}>
									<BookOpen size={isMobile ? 18 : 14} /> <span>Open page</span>
								</a>
								<button type="button" class="dropdown-action-btn" aria-expanded="false" onclick={() => { colorPickerPageId = node.id; }}>
									<Palette size={isMobile ? 18 : 14} /> <span>Title color</span>
								</button>
							{/if}
						<form method="POST" action="/?/sidebarFolder" use:enhance={() => {
							return async ({ result, update }) => {
								if (result.type === 'success') openMenuPageId = null;
								await update();
							};
						}}>
							<input type="hidden" name="id" value={node.id} />
							<input type="hidden" name="folder" value={sidebarFolderPageIds.has(node.id) ? '0' : '1'} />
							<button type="submit" class="dropdown-action-btn">
								{#if sidebarFolderPageIds.has(node.id)}<FileText size={isMobile ? 18 : 14} />{:else}<Type size={isMobile ? 18 : 14} />{/if}
								<span>{sidebarFolderPageIds.has(node.id) ? 'Convert to page' : 'Convert to title'}</span>
							</button>
						</form>
						<form method="POST" action="/?/create" use:enhance={sidebarCreateNavigation.enhance}>
							<input type="hidden" name="parentId" value={node.id} />
							<input type="hidden" name="title" value="Untitled" />
							<button type="submit" class="dropdown-action-btn" title="Add child page">
								<Plus size={isMobile ? 18 : 14} /> <span>Add subpage</span>
							</button>
						</form>
						<button class="dropdown-action-btn" title="Rename inline" onclick={(e) => { openMenuPageId = null; startEditingTitle(node.id, node.title, e); }}>
							<Edit3 size={isMobile ? 18 : 14} /> <span>Rename</span>
						</button>
						<button
							id={`page-delete-trigger-${node.id}`}
							type="button"
							class="dropdown-action-btn hover-trash"
							title="Move to trash"
							onclick={() => { pendingPageDelete = { id: node.id, title: node.title, version: node.version }; }}
						>
							<Trash size={isMobile ? 18 : 14} /> <span>Delete</span>
						</button>
						{/if}
					</div>
				{/if}
			</div>

			{#if !sidebarFolderPageIds.has(node.id) && node.children && node.children.length > 0}
				<button
					type="button"
					class="page-row-disclosure"
					onclick={(e) => toggleNodeExpand(node.id, e)}
					aria-label={expandedNodes.has(node.id) ? 'Collapse subpages' : 'Expand subpages'}
				>
					{#if expandedNodes.has(node.id)}
						<ChevronDown size={16} />
					{:else}
						<ChevronRight size={16} />
					{/if}
				</button>
			{/if}
		</div>

		<!-- Recursive Child Rendering -->
		{#if node.children && node.children.length > 0 && expandedNodes.has(node.id)}
			<div class="page-children">
				{#each node.children as child (child.id)}
					{@render renderNode(child, depth + 1)}
				{/each}
			</div>
		{/if}
		</div>
{/snippet}

<script module>
	// Custom action to focus renaming inputs immediately on mount
	export function focusOnMount(node: HTMLInputElement) {
		node.focus();
		node.select();
	}
</script>

<style>
	.update-notice { display: flex; align-items: center; gap: 11px; width: 100%; border: 0; border-radius: 7px; padding: 9px 8px 9px 5px; background: #f5eddc; color: #75521d; cursor: pointer; text-align: left; font-size: 15px; font-weight: 600; }
	.update-notice:hover { background: #ede0c7; }
	.update-notice:focus-visible { outline: 2px solid #a17835; outline-offset: 2px; }
	:global(.dark) .update-notice { background: #332b1f; color: #e1bb79; }
	:global(.dark) .update-notice:hover { background: #423522; }
	.update-notice :global(svg) { flex: 0 0 auto; }
	.update-dialog { position: fixed; inset: 0; margin: auto; width: min(320px, calc(100vw - 32px)); height: fit-content; max-height: calc(100dvh - 32px); overflow: auto; border: 1px solid var(--border-color); border-radius: 12px; padding: 20px; background: var(--bg-canvas); color: var(--text-main); }
	.update-dialog::backdrop { background: rgba(0, 0, 0, 0.5); }
	.client-update-notice { position: fixed; z-index: 300; top: 50%; left: 50%; transform: translate(-50%, -50%); width: min(360px, calc(100% - 32px)); display: flex; align-items: center; gap: 12px; padding: 16px; border: 1px solid var(--border-color); border-radius: 10px; background: var(--bg-canvas); color: var(--text-main); box-shadow: 0 6px 24px rgb(0 0 0 / 22%); font-size: 15px; line-height: 1.4; }
	.client-update-notice button { flex-shrink: 0; cursor: pointer; color: var(--text-main); font-weight: 600; }
	.client-update-dismiss { display: flex; align-items: center; justify-content: center; color: var(--text-muted) !important; }
	.update-details { color: var(--text-muted); font-size: 14px; line-height: 1.5; }
	.update-dialog-header { align-items: center; }
	.update-status { display: flex; align-items: center; gap: 10px; color: var(--text-main); font-weight: 500; }
	.status-up-to-date { color: #287a4f; }
	.status-available { color: #75521d; }
	:global(.dark) .status-up-to-date { color: #8ecda4; }
	:global(.dark) .status-available { color: #e1bb79; }
	.update-status-icon { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; flex: 0 0 auto; border-radius: 9px; background: #f5eddc; color: #75521d; }
	:global(.dark) .update-status-icon { background: #332b1f; color: #e1bb79; }
	.update-links { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; margin-top: 18px; }
	.update-details a { color: var(--text-main); text-decoration-color: var(--text-muted); text-underline-offset: 3px; }
	.update-details a:hover { text-decoration-color: currentColor; }
	.theme-icon { display: inline-flex; }
	.theme-icon-dark-mode { display: none; }
	:global(html.dark) .theme-icon-light-mode { display: none; }
	:global(html.dark) .theme-icon-dark-mode { display: inline-flex; }

	.auth-route-shell {
		min-height: 100vh;
		width: 100%;
	}
	/* Sidebar Custom Additions */

	.empty-tree-message {
		font-size: 13px;
		color: var(--text-muted);
		padding: 16px 12px;
		text-align: center;
		line-height: 1.4;
	}

	/* Gutter Hover actions on Page Item */
	.page-actions-gutter {
		display: flex;
		gap: 2px;
		margin-left: auto;
		opacity: 0;
		transition: opacity var(--transition-speed);
		z-index: 2;
		position: relative;
	}

	.page-item-row:hover .page-actions-gutter,
	.page-actions-gutter.menu-open {
		opacity: 1;
	}

	:global(.mobile) .page-actions-gutter {
		opacity: 1;
		position: absolute;
		left: 24px;
		right: auto;
		top: calc(100% - 4px);
	}

	:global(.mobile) .page-actions-gutter.menu-above {
		top: 4px;
	}

	:global(.mobile) .page-item-row {
		-webkit-touch-callout: none;
		-webkit-user-select: none;
		user-select: none;
	}

	:global(.mobile) .page-item-link {
		-webkit-user-drag: none;
		-webkit-user-select: none;
		user-select: none;
	}

	.page-item-row:has(.menu-open) {
		z-index: 3;
	}

	.page-item-row[draggable='true'] {
		cursor: grab;
	}

	.page-item-row.dragging {
		opacity: 0.45;
		cursor: grabbing;
	}

	.page-item-row.drop-before::before,
	.page-item-row.drop-after::after {
		content: '';
		position: absolute;
		left: 6px;
		right: 4px;
		height: 2px;
		background: var(--accent-color);
		border-radius: 2px;
	}

	.page-item-row.drop-before::before {
		top: -2px;
	}

	.page-item-row.drop-after::after {
		bottom: -2px;
	}

	.page-item-row.drop-inside {
		background: color-mix(in srgb, var(--accent-color) 16%, var(--hover-sidebar));
		outline: 1px solid var(--accent-color);
	}

	.gutter-action-btn {
		width: 22px;
		height: 22px;
		border-radius: 3px;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--text-muted);
		transition: background var(--transition-speed), color var(--transition-speed);
	}

	.gutter-action-btn:hover {
		background-color: var(--hover-icon);
		color: var(--text-main);
	}

	:global(.mobile) .gutter-action-btn {
		width: 32px;
		height: 32px;
		border-radius: 5px;
	}

	.sidebar-folder-toggle {
		position: relative;
		border: 0;
		background: transparent;
		text-align: left;
		color: var(--title-color, var(--text-muted));
		padding-left: 2px;
		gap: 2px;
	}
	:global(.page-item-row.sidebar-title) .sidebar-folder-toggle .page-title {
		color: var(--title-color, var(--text-muted));
		font-size: 0.9em;
		font-weight: 500;
	}
	.folder-chevron {
		width: 16px;
		display: flex;
		flex-shrink: 0;
		justify-content: center;
		align-items: center;
		align-self: center;
		opacity: 0;
		transition: opacity var(--transition-speed);
	}
	.sidebar-folder-toggle:hover .folder-chevron,
	.sidebar-folder-toggle:focus-visible .folder-chevron { opacity: 1; }

	/* Page Options Dropdown */
	.title-color-picker { padding: 4px 8px; }
	.title-color-options { display: grid; grid-template-columns: repeat(5, 28px); gap: 2px; }
	.title-color-option { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 5px; }
	.title-color-option:hover, .title-color-option:focus-visible, .title-color-option[aria-pressed='true'] { background: var(--hover-sidebar); }
	.title-color-option span { width: 16px; height: 16px; border-radius: 50%; }
	:global(.mobile) .title-color-options { grid-template-columns: repeat(5, 32px); }
	:global(.mobile) .title-color-option { width: 32px; height: 32px; }

	.page-options-dropdown {
		position: absolute;
		right: 28px;
		top: 0;
		background-color: var(--bg-canvas);
		border: 1px solid var(--border-color);
		border-radius: 6px;
		padding: 4px;
		display: flex;
		flex-direction: column;
		gap: 2px;
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
		z-index: 50;
		min-width: 170px;
	}
	
	.dropdown-action-btn {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 6px 8px;
		border: none;
		background: transparent;
		color: var(--text-main);
		font-size: 13px;
		white-space: nowrap;
		border-radius: 4px;
		cursor: pointer;
		text-align: left;
		text-decoration: none;
		transition: background var(--transition-speed), color var(--transition-speed);
	}
	
	.dropdown-action-btn:hover {
		background-color: var(--hover-sidebar);
	}
	
	.dropdown-action-btn.hover-trash:hover {
		background-color: var(--bg-red);
		color: var(--error-color);
	}

	:global(.mobile) .page-options-dropdown {
		left: 0;
		right: auto;
		overflow-y: auto;
		min-width: 190px;
		padding: 6px;
		gap: 3px;
	}

	:global(.mobile) .menu-above .page-options-dropdown {
		top: auto;
		bottom: 0;
	}

	:global(.mobile) .dropdown-action-btn {
		gap: 10px;
		padding: 10px 12px;
		font-size: 14px;
		border-radius: 5px;
	}

	/* Inline rename formatting */
	.inline-rename-form {
		flex: 1;
		display: flex;
		align-items: center;
		z-index: 2;
	}

	.inline-rename-input {
		width: 100%;
		font-size: 15px;
		background: var(--bg-canvas);
		border: 1px solid var(--accent-color);
		border-radius: 3px;
		padding: 1px 4px;
		color: var(--text-main);
	}

	.trash-panel,
	.settings-panel {
		position: absolute;
		inset: 0;
		overflow-y: auto;
		background: var(--bg-canvas);
		padding: calc(24px + env(safe-area-inset-top)) max(24px, calc((100% - 720px) / 2)) calc(24px + env(safe-area-inset-bottom));
		z-index: 40;
		scrollbar-width: thin;
	}

	.utility-view .header,
	.utility-view .canvas-wrapper {
		visibility: hidden;
	}

	.trash-panel {
		display: flex;
		flex-direction: column;
	}

	:global(:where(.app-container:not(.mobile))) .settings-panel {
		padding-top: calc(36px + env(safe-area-inset-top));
	}

	.settings-panel-header {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 4px 0 8px;
		margin-bottom: 12px;
	}

	.settings-panel-heading {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.settings-panel-title {
		font-size: 19px;
		font-weight: 650;
		color: var(--text-main);
	}

	.utility-menu-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 38px;
		height: 38px;
		flex-shrink: 0;
		border-radius: 8px;
		font-size: 14px;
		line-height: 1;
		color: var(--text-muted);
	}

	.utility-menu-btn:hover {
		background: var(--hover-sidebar);
		color: var(--text-main);
	}

	.settings-section {
		padding: 8px 0;
	}

	.settings-section + .settings-section {
		margin-top: 12px;
	}

	.settings-appearance { padding-top: 0; }
	.settings-page-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; max-width: 460px; }
	.settings-page-options .settings-section { min-width: 0; margin-top: 0; }

	.default-page-setting { padding: 4px 9px; }
	.startup-page-select { position: relative; width: min(100%, 220px); }
	.startup-page-select summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 9px 10px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: var(--bg-canvas);
		color: var(--text-main);
		font-size: 14px;
		cursor: pointer;
		list-style: none;
	}
	.startup-page-select summary::-webkit-details-marker { display: none; }
	.startup-page-select summary:focus-visible, .startup-page-options button:focus-visible { outline: 2px solid var(--text-muted); outline-offset: -2px; }
	.startup-page-select summary span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.startup-page-select summary :global(svg) { flex-shrink: 0; color: var(--text-muted); }
	.startup-page-options {
		position: absolute;
		z-index: 50;
		top: calc(100% + 4px);
		left: 0;
		right: 0;
		max-height: min(320px, 50vh);
		overflow-y: auto;
		scrollbar-width: none;
		padding: 4px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: var(--bg-canvas);
		box-shadow: 0 6px 18px rgb(0 0 0 / 15%);
	}
	.startup-page-options::-webkit-scrollbar { display: none; }
	.startup-page-options button { display: block; width: 100%; padding: 8px 10px; border-radius: 5px; color: var(--text-main); font-size: 14px; text-align: left; }
	.startup-page-options button:hover, .startup-page-options button[aria-pressed='true'] { background: var(--hover-sidebar); }
	.startup-page-options hr { border: 0; border-top: 1px solid var(--border-color); margin: 8px 4px; }
	.default-page-error { color: var(--error-color); font-size: 13px; }

	.settings-section-title {
		display: block;
		padding: 0 9px 6px;
		font-size: 13px;
		font-weight: 600;
		letter-spacing: 0.5px;
		text-transform: uppercase;
		color: var(--text-muted);
	}

	.settings-action {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		min-height: 38px;
		padding: 7px 8px;
		border: 1px solid transparent;
		border-radius: 6px;
		color: var(--text-main);
		font-size: 16px;
		text-align: left;
		text-decoration: none;
		transition: background var(--transition-speed);
	}

	:global(:where(.app-container:not(.mobile))) .settings-action:hover {
		background: var(--hover-sidebar);
		border-color: var(--border-color);
	}

	.settings-action:focus-visible {
		outline: 2px solid var(--accent-color);
		outline-offset: -2px;
	}

	.settings-action.settings-danger {
		color: var(--error-color);
	}

	.settings-action.settings-danger :global(svg) {
		color: var(--error-color);
	}

	.settings-action:disabled {
		opacity: 0.6;
		cursor: wait;
	}

	.settings-account-section {
		padding: 8px 0;
	}

	.settings-action :global(svg) {
		color: var(--text-muted);
		width: 18px;
		height: 18px;
		flex: 0 0 auto;
	}

	.notion-import-input {
		display: none;
	}

	.notion-import-warning {
		color: var(--text-muted);
	}

	.notion-import-confirm {
		margin-top: 2px;
		color: var(--accent-color);
	}

	.notion-import-modal-backdrop {
		position: fixed;
		inset: 0;
		z-index: 200;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 20px;
		background: rgb(0 0 0 / 42%);
	}

	.page-delete-confirmation-backdrop {
		position: fixed;
		inset: 0;
		z-index: 220;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 20px;
		background: rgb(0 0 0 / 46%);
	}

	.page-delete-confirmation-dialog {
		width: min(360px, 100%);
		padding: 20px;
		border: 1px solid var(--border-color);
		border-radius: 12px;
		background: var(--bg-canvas);
		box-shadow: 0 18px 50px rgba(0, 0, 0, 0.24);
		color: var(--text-main);
	}

	.page-delete-confirmation-dialog h2 {
		margin: 0;
		font-size: 17px;
		font-weight: 650;
	}

	.page-delete-confirmation-dialog p {
		margin: 9px 0 0;
		color: var(--text-muted);
		font-size: 13px;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}

	.page-delete-confirmation-actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 20px;
	}

	.page-delete-confirmation-actions button {
		min-width: 72px;
		min-height: 36px;
		padding: 0 12px;
		border: 1px solid var(--border-color);
		border-radius: 7px;
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}

	.page-delete-cancel {
		background: var(--bg-sidebar);
		color: var(--text-main);
	}

	.page-delete-confirm {
		border-color: color-mix(in srgb, var(--error-color) 55%, transparent);
		background: var(--error-color);
		color: #fff;
	}

	.page-delete-confirmation-actions button:focus-visible {
		outline: 2px solid var(--accent-color);
		outline-offset: 2px;
	}

	.notion-import-modal {
		width: min(440px, 100%);
		padding: 20px;
		border: 1px solid var(--border-color);
		border-radius: 12px;
		background: var(--bg-canvas);
		box-shadow: 0 18px 50px rgba(0, 0, 0, 0.2);
	}

	.share-link-dialog {
		width: min(520px, 100%);
		max-height: min(760px, calc(100dvh - 40px));
		display: flex;
		flex-direction: column;
		color: var(--text-main);
	}

	.share-link-dialog .notion-import-modal-header > div {
		min-width: 0;
		width: 100%;
	}

	.share-link-url {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.share-link-label {
		display: block;
		margin: 18px 0 6px;
		color: var(--text-main);
		font-size: 12px;
		font-weight: 600;
	}

	.share-link-input {
		width: 100%;
		min-width: 0;
		border: 1px solid var(--border-color);
		border-radius: 7px;
		padding: 10px 11px;
		background: var(--bg-sidebar);
		color: var(--text-main);
		font: inherit;
		font-size: 14px;
	}

	.share-link-input:focus {
		outline: 2px solid var(--accent-color);
		outline-offset: 1px;
	}

	.share-target-list {
		flex: 0 1 auto;
		max-height: min(440px, 52dvh);
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		margin-top: 16px;
		padding: 2px;
		scrollbar-width: none;
	}

	.share-target-list::-webkit-scrollbar { display: none; }

	.share-target-option {
		width: 100%;
		min-height: 52px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 10px 14px;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--text-main);
		text-align: left;
		font: inherit;
		font-size: 16px;
		cursor: pointer;
	}

	.share-target-option:hover,
	.share-target-option.selected {
		background: var(--hover-sidebar);
	}

	.share-target-option.selected {
		color: var(--accent-color);
	}

	.share-target-option-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.share-target-empty {
		margin: 12px;
		color: var(--text-muted);
		font-size: 13px;
	}

	.share-link-actions {
		display: flex;
		flex-shrink: 0;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 18px;
	}

	.share-link-actions button {
		min-height: 44px;
		padding: 0 16px;
		border: 1px solid var(--border-color);
		border-radius: 7px;
		font: inherit;
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
	}

	.share-link-discard {
		background: var(--bg-sidebar);
		color: var(--text-main);
	}

	.share-link-add {
		border-color: var(--accent-color) !important;
		background: var(--accent-color);
		color: #fff;
	}

	.share-link-actions button:disabled {
		opacity: 0.55;
		cursor: default;
	}

	.share-link-actions button:focus-visible,
	.share-target-option:focus-visible {
		outline: 2px solid var(--accent-color);
		outline-offset: 2px;
	}

	.notion-import-modal-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 14px;
	}

	.notion-import-modal-header h2 {
		margin: 0;
		font-size: 17px;
		font-weight: 650;
		color: var(--text-main);
	}

	.notion-import-modal-header p {
		margin: 8px 0 0;
		font-size: 12px;
		line-height: 1.45;
		color: var(--text-muted);
	}

	.notion-import-modal-close {
		flex: 0 0 auto;
		width: 28px;
		height: 28px;
		border: 0;
		border-radius: 6px;
		color: var(--text-muted);
		font-size: 20px;
		line-height: 1;
		background: transparent;
		cursor: pointer;
	}

	.notion-import-modal-close:hover {
		background: var(--hover-sidebar);
		color: var(--text-main);
	}

	.notion-import-modal-status,
	.notion-import-modal-success,
	.notion-import-modal-error,
	.notion-import-modal-preview {
		margin: 18px 0 0;
		font-size: 13px;
		line-height: 1.45;
	}

	.notion-import-modal-status {
		color: var(--text-muted);
	}

	.notion-import-modal-success {
		color: var(--success-color, #2f855a);
	}

	.notion-import-modal-error {
		color: var(--error-color);
	}

	.notion-import-modal-preview {
		display: grid;
		gap: 7px;
		color: var(--text-main);
	}

	.notion-import-modal-preview p {
		margin: 0;
	}

	.trash-panel-header {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 4px 6px 8px;
		font-size: 19px;
		font-weight: 600;
		color: var(--text-main);
		border-bottom: 1px solid var(--border-color);
	}

	.trash-list {
		flex: 1;
		overflow-y: auto;
		padding: 6px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.trash-panel-footer {
		padding: 12px 6px 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.trash-cleanup-btn {
		display: flex;
		align-items: center;
		gap: 9px;
		width: 100%;
		min-height: 38px;
		padding: 8px 9px;
		border: 1px solid transparent;
		border-radius: 5px;
		color: var(--text-main);
		font-size: 15px;
		text-align: left;
		transition: background var(--transition-speed), border-color var(--transition-speed);
	}

	.trash-cleanup-btn:hover:not(:disabled) {
		background: var(--hover-sidebar);
		border-color: var(--border-color);
	}

	.trash-cleanup-btn :global(svg) {
		color: var(--text-muted);
		width: 18px;
		height: 18px;
	}

	.trash-cleanup-btn:disabled {
		opacity: 0.45;
		cursor: default;
	}

	.empty-trash-btn:not(:disabled) { color: var(--error-color); }
	.empty-trash-btn:not(:disabled) :global(svg) { color: var(--error-color); }
	.unused-cleanup-btn:not(:disabled) { color: var(--error-color); }
	.unused-cleanup-btn:not(:disabled) :global(svg) { color: var(--error-color); }
	.unused-upload-count { margin-left: auto; color: var(--text-muted); font-size: 13px; font-variant-numeric: tabular-nums; }
	.count-retry { color: var(--text-main); text-decoration: underline; }

	.trash-cleanup-message {
		margin: 4px 6px 0;
		font-size: 13px;
		line-height: 1.45;
		color: var(--text-main);
	}

	.trash-cleanup-message.cleanup-toast {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		max-width: calc(100% - 48px);
		margin: 0;
		padding: 9px 12px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: var(--bg-sidebar);
		color: var(--text-main);
		box-shadow: 0 4px 16px rgb(0 0 0 / 12%);
		pointer-events: none;
	}

	.trash-item {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 7px 10px;
		border-radius: 5px;
		font-size: 16px;
		color: var(--text-main);
	}

	.trash-item:hover {
		background-color: var(--hover-sidebar);
	}

	.trash-item-title {
		flex: 1;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.trash-item-actions {
		display: flex;
		gap: 2px;
	}

	.trash-action-btn {
		width: 32px;
		height: 32px;
		border-radius: 6px;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--text-muted);
		transition: background var(--transition-speed);
	}

	.trash-action-btn :global(svg) {
		width: 16px;
		height: 16px;
	}

	.trash-action-btn:hover {
		background-color: var(--hover-icon);
		color: var(--text-main);
	}

	.trash-action-btn.delete-perm:hover {
		color: var(--error-color);
	}

	.empty-trash-message {
		font-size: 15px;
		color: var(--text-muted);
		text-align: center;
		padding: 28px;
	}

	/* Sidebar Search Styles */
	.sidebar-search-container {
		position: relative;
		flex: 1;
		min-width: 0;
		width: auto;
		margin: 0;
		display: flex;
		flex-direction: column;
	}

	.sidebar-search-input-wrapper {
		display: flex;
		align-items: center;
		background-color: var(--hover-sidebar);
		border: 1px solid var(--border-color);
		border-radius: 8px;
		padding: 1px 4px 1px 10px;
		gap: 8px;
		width: 100%;
	}

	.sidebar-search-input-wrapper input {
		flex: 1;
		background: transparent;
		border: none;
		outline: none;
		font-size: 14px;
		color: var(--text-main);
		font-family: inherit;
		min-width: 0;
	}

	.sidebar-search-input-wrapper input::placeholder {
		color: var(--text-muted);
	}

	:global(.mobile) .sidebar-search-input-wrapper {
		padding: 3px 5px 3px 10px;
		gap: 10px;
		border-radius: 8px;
	}

	:global(.mobile) .sidebar-search-input-wrapper input {
		font-size: 16px;
	}

	:global(.mobile) :global(.sidebar-search-icon) {
		width: 18px;
		height: 18px;
	}

	:global(.sidebar-search-icon) {
		color: var(--text-muted);
		flex-shrink: 0;
	}

	.sidebar-search-close {
		flex-shrink: 0;
		width: 32px;
		height: 32px;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.sidebar-search-close:hover {
		color: var(--text-main);
	}

	.sidebar-search-results {
		position: absolute;
		top: 100%;
		left: 0;
		right: 0;
		margin-top: 4px;
		background-color: color-mix(in srgb, var(--bg-sidebar) 85%, transparent);
		backdrop-filter: blur(20px);
		-webkit-backdrop-filter: blur(20px);
		border: 1px solid var(--border-color);
		border-radius: 6px;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
		z-index: 100;
		max-height: 250px;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		padding: 4px;
	}

	.sidebar-search-result-item {
		display: flex;
		align-items: flex-start;
		padding: 6px 10px;
		border-radius: 4px;
		gap: 8px;
		font-size: 14px;
		color: var(--text-main);
		text-decoration: none;
		transition: background var(--transition-speed);
	}

	.sidebar-search-result-item:hover,
	.sidebar-search-result-item.focused {
		background-color: var(--hover-sidebar);
	}

	.sidebar-result-icon {
		display: flex;
		align-items: center;
		color: var(--text-muted);
		flex-shrink: 0;
		margin-top: 2px;
	}

	.sidebar-result-body {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1;
	}

	.sidebar-result-title {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		font-weight: 500;
	}

	.sidebar-result-snippet {
		font-size: 11px;
		color: var(--text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		margin-top: 2px;
	}

	.sidebar-result-snippet :global(b) {
		color: var(--text-main);
		font-weight: 700;
		background-color: var(--selection-bg);
		padding: 0 2px;
		border-radius: 2px;
	}

	.sidebar-create-page-menu { position: relative; }
	.create-page-popover { position: absolute; right: 0; bottom: calc(100% + 6px); width: 160px; padding: 6px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--bg-sidebar); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15); z-index: 25; }
	.create-page-option { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px; border: 0; border-radius: 5px; background: transparent; color: var(--text-main); cursor: pointer; text-align: left; }
	.create-page-option:hover, .create-page-option:focus-visible { background: var(--bg-gray); }

	.footer-row {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		align-items: center;
		justify-items: center;
		gap: 0;
		width: 100%;
		padding: 4px 0 0;
	}

	.sidebar-profile {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		max-width: 36px;
		min-width: 0;
		min-height: 36px;
		padding: 0;
		border-radius: 6px;
		color: var(--text-main);
	}
	.sidebar-profile:focus-visible { outline: 2px solid var(--text-main); outline-offset: 2px; }
	.sidebar-profile-avatar {
		display: grid;
		place-items: center;
		width: min(34px, 100%);
		aspect-ratio: 1;
		border-radius: 50%;
		background: var(--sidebar-surface);
		color: var(--text-main);
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text-main) 15%, transparent);
		font-size: 16px;
		font-weight: 600;
		line-height: 1;
		text-align: center;
		transition: background var(--transition-speed), box-shadow var(--transition-speed);
	}
	:global(:where(.app-container:not(.mobile))) .sidebar-profile:hover .sidebar-profile-avatar {
		background: color-mix(in srgb, var(--text-main) 6%, var(--sidebar-surface));
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text-main) 25%, transparent);
	}
	.sidebar-profile-settings {
		position: absolute;
		right: -2px;
		bottom: -2px;
		display: grid;
		place-items: center;
		width: 15px;
		height: 15px;
		border: 1px solid var(--sidebar-surface);
		border-radius: 50%;
		background: var(--sidebar-surface);
		color: var(--text-muted);
	}
	.footer-row .sidebar-create-page-menu,
	.footer-row .editor-text-size-menu { width: 100%; min-width: 0; }
	.footer-row .footer-icon-btn { width: 100%; max-width: 36px; margin-inline: auto; }
	:global(.mobile) .footer-row { grid-template-columns: repeat(4, minmax(0, 1fr)); }
	:global(.mobile) .footer-row .footer-icon-btn { max-width: 40px; }
	:global(.mobile) .sidebar-profile { max-width: 40px; min-height: 40px; }

	.footer-left-actions {
		display: contents;
	}

	.footer-right-actions {
		display: contents;
	}

	.full-width-trigger.active,
	.full-width-trigger:not(:disabled):hover {
		background-color: var(--hover-sidebar);
		color: var(--accent-color);
	}

	.full-width-trigger:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.canvas.full-width {
		max-width: none;
		width: calc(100% - clamp(48px, 8vw, 160px));
	}

	@media (max-width: 767px) {
		.canvas.full-width {
			width: 100%;
		}
	}

	.text-size-trigger.active,
	.text-size-trigger:not(:disabled):hover {
		background-color: var(--hover-sidebar);
		color: var(--text-main);
	}

	.text-size-trigger:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.text-size-popover {
		position: absolute;
		right: 0;
		bottom: calc(100% + 6px);
		width: 148px;
		padding: 6px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: color-mix(in srgb, var(--bg-sidebar) 96%, transparent);
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
		z-index: 25;
	}

	.text-size-popover-title {
		display: block;
		padding: 4px 6px 6px;
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.5px;
		text-transform: uppercase;
		color: var(--text-muted);
	}

	.text-size-option {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 6px;
		border-radius: 5px;
		color: var(--text-muted);
		font-size: 12px;
		text-align: left;
	}

	.text-size-option:hover,
	.text-size-option.active {
		background: var(--hover-sidebar);
		color: var(--text-main);
	}

	.text-size-option.active {
		color: var(--accent-color);
	}

	.footer-icon-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		border-radius: 6px;
		color: var(--text-muted);
		transition: background var(--transition-speed), color var(--transition-speed);
		position: relative;
	}

	.footer-icon-btn :global(svg) {
		width: 20px;
		height: 20px;
	}

	.footer-icon-btn:hover {
		background-color: var(--hover-sidebar);
		color: var(--text-main);
	}

	.trash-badge-bubble {
		position: absolute;
		top: 1px;
		right: 1px;
		background-color: #b52d2d;
		color: #fff;
		font-size: 9px;
		min-width: 14px;
		height: 14px;
		padding: 0 3px;
		border-radius: 7px;
		display: flex;
		align-items: center;
		justify-content: center;
		font-weight: 700;
		border: 1px solid var(--bg-sidebar);
	}
</style>
