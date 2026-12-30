<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll, pushState } from '$app/navigation';
	import { page } from '$app/stores';
	import { onMount, onDestroy, getContext, untrack } from 'svelte';
	import { Editor, Extension, ResizableNodeView, mergeAttributes } from '@tiptap/core';
	import type { JSONContent, ResizableNodeViewDirection } from '@tiptap/core';
	import { Selection, NodeSelection, Plugin, TextSelection, type Transaction } from '@tiptap/pm/state';
	import { Decoration, DecorationSet } from '@tiptap/pm/view';
	import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
	import StarterKit from '@tiptap/starter-kit';
	import { ColumnLayout } from '$lib/editor/extensions/ColumnLayout';
	import { Column } from '$lib/editor/extensions/Column';
	import { Poetry } from '$lib/editor/extensions/Poetry';
	import { unwrapPoetryBlock } from '$lib/editor/poetry-conversion';
	import { convertBlockWrapper, convertSelectedParagraphs } from '$lib/editor/selection-block-conversion';
	import { Commands } from '$lib/editor/extensions/Commands';
	import { createTodoPageGuard, todoPageListCount } from '$lib/editor/todo-page-guard';
	import { DetailsClipboard } from '$lib/editor/extensions/DetailsClipboard';
	import { handleToggleHeadingBeforeInput, insertParagraphBesideToggleHeading } from '$lib/editor/extensions/ToggleHeadingEnter';
	import { PreserveDetailsLevel } from '$lib/editor/extensions/PreserveDetailsLevel';
	import { DatabaseBlock } from '$lib/editor/extensions/DatabaseBlockExtension.svelte';
	import { LinkBookmark, linkBookmarkHost, normalizeLinkBookmarkUrl } from '$lib/editor/extensions/LinkBookmark';
	import { FileAttachment } from '$lib/editor/extensions/FileAttachment';
	import { TextStyle } from '@tiptap/extension-text-style';
	import { Color } from '@tiptap/extension-color';
	import { Highlight } from '@tiptap/extension-highlight';
	import TiptapImage from '@tiptap/extension-image';
	import Details, { DetailsContent, DetailsSummary } from '@tiptap/extension-details';
	import { BubbleMenu } from '@tiptap/extension-bubble-menu';
	import { Link as TiptapLink } from '@tiptap/extension-link';
	import {
		EnhancedTaskList as TaskList,
		EnhancedTaskItem as TaskItem,
		TASK_INTERACTION_META
	} from '$lib/editor/extensions/TaskListExtension';
	import { Table as TiptapTable } from '@tiptap/extension-table';
	import { TableRow } from '@tiptap/extension-table-row';
	import { TableHeader } from '@tiptap/extension-table-header';
	import { TableCell } from '@tiptap/extension-table-cell';
	import { 
		CloudLightning, Plus, GripVertical, Trash2, Copy,
		Heading1, Heading2, Heading3, Type, Quote, Code, 
		List, ListOrdered, Bold, Italic, Link as LinkIcon, Bookmark, Palette, Feather,
		CheckSquare, Minus, Table as TableIcon, ChevronRight,
		ChevronDown, ChevronsDownUp, ChevronsUpDown, Database, Image as ImageIcon, Paperclip, X, Undo2
	} from 'lucide-svelte';

	import { CURATED_ICONS } from '$lib/icons';
	import { ICON_COLORS } from '$lib/icon-colors';
	import PageIcon from '$lib/components/PageIcon.svelte';
	import AndroidFormattingSheet from '$lib/editor/AndroidFormattingSheet.svelte';
	import { createAndroidFormattingSelection, createAndroidFormattingSelectionTracker, getAndroidFormattingSelection } from '$lib/editor/android-formatting-selection';
	import { constrainImageSizeToWidth } from '$lib/editor/image-resize';
	import { writeImageToClipboard } from '$lib/editor/image-clipboard';
	import { createAutosaveController } from '$lib/editor/autosave-controller.js';
	import { createSearchHighlightPlugin, searchHighlightKey } from '$lib/editor/search-highlight.js';
	import { blockMenuHighlightKey, createBlockMenuHighlight } from '$lib/editor/block-menu-highlight';
	import { findActiveBlock } from '$lib/editor/active-block';
	import { startUploadActivity, type UploadActivity } from '$lib/editor/upload-activity';
	import { createLinkPasteHandlers } from '$lib/editor/link-paste';

	let { data } = $props();
	
	let subPages = $derived(
		(data.activePages || [])
			.filter((p: any) => p.parentId === data.pageRecord.id)
			.sort((a: any, b: any) => a.position - b.position)
	);
	
	// Local state bound to input elements for title and icon
	function initialPageTitle() {
		return data.pageRecord.title;
	}

	function initialPageLockState() {
		return data.pageRecord.isLocked === 1;
	}

	function initialPageIcon() {
		return data.pageRecord.icon || '📄';
	}

	function initialPageIconColor() {
		return data.pageRecord.iconColor || null;
	}

	let title = $state(initialPageTitle());
	let isLocked = $state(initialPageLockState());
	let icon = $state(initialPageIcon());
	let iconColor = $state<string | null>(initialPageIconColor());
	
	let isIconPickerOpen = $state(false);
	let iconInputText = $state('');

	function selectIcon(newIcon: string) {
		if (isLocked || isLockRequestInFlight) return;
		icon = newIcon.trim();
		if (icon === '📄') iconColor = null;
		isIconPickerOpen = false;
		submitIconChange();
	}

	function selectIconColor(newColor: string | null) {
		if (isLocked || isLockRequestInFlight) return;
		iconColor = newColor;
		submitIconChange();
	}

	let isLockRequestInFlight = $state(false);

	async function togglePageLock() {
		if (isLockRequestInFlight) return;

		// Snapshot the document before the editor becomes read-only so the lock
		// barrier flushes the exact state the user sees.
		const contentBeforeLock = !isLocked && editor ? editor.getJSON() : null;
		isLockRequestInFlight = true;
		try {
			if (!isLocked && editor) {
				triggerAutosave(JSON.stringify(contentBeforeLock ?? editor.getJSON()));
			}
			// Locking waits for normal edits; unlocking waits for any task-checkbox
			// or toggle save that was allowed while the page was read-only.
			const saved = await flushPendingSave();
			if (!saved) return;

			const response = await fetch(`/api/pages/${data.pageRecord.id}/lock`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ isLocked: !isLocked, expectedVersion: autosaveController.getVersion(data.pageRecord.id) ?? data.pageRecord.version })
			});
			const result = await response.json();
			if (!response.ok || !result.success) {
				throw new Error(result.error || 'Unable to update page lock');
			}
			isLocked = result.isLocked;
			autosaveController.markSaved({ pageId: data.pageRecord.id, contentJson: editor ? JSON.stringify(editor.getJSON()) : data.pageRecord.contentJson }, result.version);
			await invalidateAll();
		} catch (err) {
			console.error('Lock update failed:', err);
		} finally {
			isLockRequestInFlight = false;
		}
	}

	function handlePageLockShortcut(event: KeyboardEvent) {
		if (
			!event.shiftKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.altKey ||
			event.code !== 'KeyL' ||
			event.repeat ||
			event.defaultPrevented ||
			isLockRequestInFlight ||
			imageViewer
		) return;

		const target = event.target;
		if (target instanceof HTMLElement) {
			if (target.closest('input, textarea, select, [role="textbox"]')) return;
			if (target.isContentEditable) return;
		}

		event.preventDefault();
		void togglePageLock();
	}

	function submitIconChange() {
		setTimeout(() => {
			setFormExpectedVersion(iconForm);
			iconForm?.requestSubmit();
		}, 0);
	}

	function setFormExpectedVersion(form: HTMLFormElement | undefined) {
		if (!form) return;
		const expectedVersion = form.elements.namedItem('expectedVersion');
		if (expectedVersion instanceof HTMLInputElement) {
			expectedVersion.value = autosaveController.getVersion(data.pageRecord.id) ?? data.pageRecord.version;
		}
	}

	// Tiptap states
	let editorElement = $state<HTMLDivElement>();
	let editor = $state<Editor>();
	let editorRevision = $state(0);
	function isFormattingActive(mark: string) {
		editorRevision;
		return editor?.isActive(mark) ?? false;
	}
	let isFileDropActive = $state(false);
	let fileDragDepth = 0;
	let canUndo = $state(false);
	let editorPageId = $state<string | null>(null);
	let autosaveStatus = $state<'idle' | 'saving' | 'error' | 'conflict'>('idle');
	const draftsByPage = new Map<string, string>();
	const pendingUploadActivities = new Map<string, Set<UploadActivity>>();
	const autosaveController = createAutosaveController({
		save: savePageContent,
		onStatusChange: (status) => autosaveStatus = status,
		debounceMs: 600,
		successIndicatorMs: 300
	});
	const pageMutation = getContext<{ run?: (pageId: string, fallbackVersion: string, mutate: (version: string) => Promise<string>) => Promise<void> }>('page-mutation');
	const runPageMutation = (pageId: string, fallbackVersion: string, mutate: (version: string) => Promise<string>) =>
		autosaveController.runVersionedMutation(pageId, fallbackVersion, mutate);
	pageMutation.run = runPageMutation;
	onDestroy(() => { if (pageMutation.run === runPageMutation) delete pageMutation.run; });
	let toggleCount = $state(0);
	let openToggleCount = $state(0);

	// Bubble Menu elements and states
	let bubbleMenuElement = $state<HTMLDivElement>();
	let isColorMenuOpen = $state(false);
	let hasNativeFormatting = $state(false);
	let androidFormattingSession = $state<ReturnType<typeof createAndroidFormattingSelection> | null>(null);
	const androidFormattingSelectionTracker = createAndroidFormattingSelectionTracker();
	let nativeEditorSelectionActive = false;
	type FormattingWindow = Window & {
		AporiaFormatting?: {
			setSelectionAvailable: (available: boolean) => void;
			setPanelOpen: (open: boolean) => void;
			setPanelVisible?: (visible: boolean) => void;
		};
		__APORIA_FORMATTING__?: { open: () => boolean; close: () => void };
	};

	function canFormatNativeSelection() {
		if (!hasNativeFormatting || !editor || isLocked || !editor.isEditable || androidFormattingSession || !nativeEditorSelectionActive) return false;
		return !!(getAndroidFormattingSelection(editor.state, editor.isEditable, isLocked) ??
			androidFormattingSelectionTracker.getSelection(editor.state));
	}

	function syncNativeFormattingSelection() {
		if (!hasNativeFormatting || typeof window === 'undefined') return;
		if (!editor || isLocked || !editor.isEditable) {
			androidFormattingSelectionTracker.clear();
			nativeEditorSelectionActive = false;
		}
		(window as FormattingWindow).AporiaFormatting?.setSelectionAvailable(canFormatNativeSelection());
	}

	function handleEditorSelectionUpdate() {
		if (editor && !isLocked && editor.isEditable) {
			const current = getAndroidFormattingSelection(editor.state, editor.isEditable, isLocked);
			if (current) {
				androidFormattingSelectionTracker.remember(current);
				nativeEditorSelectionActive = true;
			}
		}
		syncNativeFormattingSelection();
	}

	function clearPendingAndroidFormattingSelection() {
		androidFormattingSelectionTracker.clear();
		nativeEditorSelectionActive = false;
		if (hasNativeFormatting) {
			(window as FormattingWindow).AporiaFormatting?.setSelectionAvailable(false);
		}
	}

	function handleAndroidFormattingPointerDown() {
		if (androidFormattingSession) return;
		// Native action-menu taps do not dispatch into the WebView. Any DOM
		// pointerdown is a new gesture and invalidates the cached text range.
		clearPendingAndroidFormattingSelection();
	}

	function handleAndroidFormattingFocusIn(event: FocusEvent) {
		if (androidFormattingSession) return;
		if (event.target === document.body || event.target === document.documentElement) return;
		if (!(event.target instanceof Node) || !editor?.view.dom.contains(event.target)) {
			clearPendingAndroidFormattingSelection();
		} else {
			syncNativeFormattingSelection();
		}
	}

	function openAndroidFormatting() {
		if (!hasNativeFormatting || !editor || isLocked || androidFormattingSession || !nativeEditorSelectionActive) return false;
		const selection = getAndroidFormattingSelection(editor.state, editor.isEditable, isLocked, !!androidFormattingSession) ??
			androidFormattingSelectionTracker.getSelection(editor.state);
		if (!selection) return false;
		const session = createAndroidFormattingSelection(selection);
		// Register synchronously: native menu dismissal happens before the sheet renders.
		editor.registerPlugin(session.plugin);
		androidFormattingSession = session;
		(window as FormattingWindow).AporiaFormatting?.setPanelOpen(true);
		syncNativeFormattingSelection();
		return true;
	}

	function closeAndroidFormatting() {
		if (androidFormattingSession && editor && !editor.isDestroyed) {
			editor.unregisterPlugin(androidFormattingSession.key);
		}
		androidFormattingSession = null;
		clearPendingAndroidFormattingSelection();
		if (typeof window !== 'undefined') {
			(window as FormattingWindow).AporiaFormatting?.setPanelOpen(false);
			syncNativeFormattingSelection();
		}
	}

	// Table interaction states
	let isTableHovered = $state(false);
	let activeTableNode = $state<HTMLTableElement | null>(null);

	// Column/Row Handles states
	let activeCellNode = $state<HTMLElement | null>(null);
	let columnHandlePosition = $state({ top: 0, left: 0 });
	let rowHandlePosition = $state({ top: 0, left: 0 });
	let isColMenuOpen = $state(false);
	let isRowMenuOpen = $state(false);
	let colMenuPosition = $state({ top: 0, left: 0 });
	let rowMenuPosition = $state({ top: 0, left: 0 });

	function handleColumnHandleClick(e: MouseEvent) {
		e.stopPropagation();
		if (isLocked || !editor || !activeCellNode) return;
		
		// Focus editor and select the cell
		editor.commands.focus();
		const pos = editor.view.posAtDOM(activeCellNode, 0);
		editor.commands.setTextSelection(pos);
		
		colMenuPosition = {
			top: columnHandlePosition.top + 16,
			left: columnHandlePosition.left
		};
		isColMenuOpen = true;
		isRowMenuOpen = false;
	}

	function handleRowHandleClick(e: MouseEvent) {
		e.stopPropagation();
		if (isLocked || !editor || !activeCellNode) return;
		
		// Focus editor and select the cell
		editor.commands.focus();
		const pos = editor.view.posAtDOM(activeCellNode, 0);
		editor.commands.setTextSelection(pos);
		
		rowMenuPosition = {
			top: rowHandlePosition.top,
			left: rowHandlePosition.left + 16
		};
		isRowMenuOpen = true;
		isColMenuOpen = false;
	}

	// Slash Command states
	let isSlashMenuOpen = $state(false);
	let slashMenuPosition = $state({ top: 0, left: 0 });
	let slashMenuOpensAbove = $state(false);
	let slashMenuMaxHeight = $state(320);
	let slashQuery = $state('');
	let slashSelectedIndex = $state(0);
	let slashCommandCallback = $state<((props: any) => void) | null>(null);
	let slashMenuElement = $state<HTMLDivElement>();

	function positionSlashMenu(anchor: DOMRect) {
		const edgeGap = 8;
		const viewportWidth = document.documentElement.clientWidth;
		const viewportHeight = document.documentElement.clientHeight;
		const menuWidth = Math.min(280, viewportWidth - edgeGap * 2);
		const preferredHeight = Math.min(320, viewportHeight - edgeGap * 2);
		const spaceAbove = Math.max(0, anchor.top - edgeGap - 6);
		const spaceBelow = Math.max(0, viewportHeight - anchor.bottom - edgeGap - 6);

		slashMenuOpensAbove = spaceBelow < preferredHeight && spaceAbove > spaceBelow;
		slashMenuMaxHeight = Math.min(320, slashMenuOpensAbove ? spaceAbove : spaceBelow);
		slashMenuPosition = {
			top: slashMenuOpensAbove ? anchor.top - 6 : anchor.bottom + 6,
			left: Math.max(edgeGap, Math.min(anchor.left, viewportWidth - menuWidth - edgeGap))
		};
	}

	let imageFileInput = $state<HTMLInputElement>();
	let attachmentFileInput = $state<HTMLInputElement>();
	let isImagePickerOpen = $state(false);
	let isImageUploading = $state(false);
	let imageUrl = $state('');
	let imageError = $state('');
	let imageInsertRange = $state<{ from: number; to: number } | null>(null);
	let attachmentError = $state('');
	let isAttachmentUploading = $state(false);
	let attachmentInsertRange = $state<{ from: number; to: number } | null>(null);
	let isLinkBookmarkPickerOpen = $state(false);
	let linkBookmarkUrl = $state('');
	let linkBookmarkTitle = $state('');
	let linkBookmarkError = $state('');
	let linkBookmarkTitleEdited = $state(false);
	let linkBookmarkInsertRange = $state<{ from: number; to: number } | null>(null);
	let linkBookmarkEditPos = $state<number | null>(null);

	// Image viewer state. The editor keeps the image's original size; zooming and
	// panning only affect this temporary preview layer.
	type ImageViewerImage = { src: string; alt: string; title: string };
	let imageViewer = $state<ImageViewerImage | null>(null);
	let imageCopyError = $state(false);
	let imageCopyErrorTimer: ReturnType<typeof setTimeout>;
	let imageViewerZoom = $state(1);
	let imageViewerPan = $state({ x: 0, y: 0 });
	let isImageViewerPanning = $state(false);
	let imageViewerGestureMoved = false;
	let imageViewerStartedOnImage = false;
	let imageViewerDragStart = { x: 0, y: 0 };
	let imageViewerPanStart = { x: 0, y: 0 };
	const imageViewerPointers = new Map<number, { x: number; y: number }>();
	let imageViewerPinchStart: { distance: number; zoom: number; center: { x: number; y: number }; pan: { x: number; y: number } } | null = null;
	let imageViewerHistoryOpen = false;
	const IMAGE_VIEWER_MIN_ZOOM = 0.5;
	const IMAGE_VIEWER_MAX_ZOOM = 4;

	function openImageViewer(image: HTMLImageElement) {
		const src = image.currentSrc || image.src;
		if (!src) return;

		imageViewer = {
			src,
			alt: image.alt || 'Image preview',
			title: image.title || image.alt || ''
		};
		imageViewerZoom = 1;
		imageViewerPan = { x: 0, y: 0 };
		pushState('', { ...$page.state, imageViewer: true });
		imageViewerHistoryOpen = true;
		document.body.classList.add('image-viewer-open');
	}

	function closeImageViewer(fromHistory = false) {
		if (!fromHistory && imageViewerHistoryOpen) history.back();
		imageViewerHistoryOpen = false;
		imageViewerPointers.clear();
		imageViewerPinchStart = null;
		imageViewer = null;
		isImageViewerPanning = false;
		document.body.classList.remove('image-viewer-open');
	}

	function setImageViewerZoom(nextZoom: number) {
		imageViewerZoom = Math.min(IMAGE_VIEWER_MAX_ZOOM, Math.max(IMAGE_VIEWER_MIN_ZOOM, nextZoom));
		if (imageViewerZoom <= 1) imageViewerPan = { x: 0, y: 0 };
	}

	function zoomImageViewerIn() {
		setImageViewerZoom(imageViewerZoom + 0.5);
	}

	function zoomImageViewerOut() {
		setImageViewerZoom(imageViewerZoom - 0.5);
	}

	function resetImageViewer() {
		imageViewerZoom = 1;
		imageViewerPan = { x: 0, y: 0 };
	}

	function handleImageViewerPopstate() {
		if (imageViewer && imageViewerHistoryOpen) closeImageViewer(true);
	}

	function handleImageViewerKeydown(event: KeyboardEvent) {
		if (!imageViewer) return;
		if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'c') {
			copyImage(event, imageViewer.src);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			closeImageViewer();
		} else if (event.key === '+' || event.key === '=') {
			event.preventDefault();
			zoomImageViewerIn();
		} else if (event.key === '-') {
			event.preventDefault();
			zoomImageViewerOut();
		} else if (event.key === '0') {
			event.preventDefault();
			resetImageViewer();
		}
	}

	function copyImage(event: Event, src: string, html?: string): boolean {
		if (!src) return false;
		clearTimeout(imageCopyErrorTimer);
		imageCopyError = false;
		const showError = () => {
			imageCopyError = true;
			clearTimeout(imageCopyErrorTimer);
			imageCopyErrorTimer = setTimeout(() => imageCopyError = false, 5000);
		};
		if (typeof navigator.clipboard?.write !== 'function' || typeof ClipboardItem === 'undefined') {
			showError();
			return false;
		}
		event.preventDefault();
		void writeImageToClipboard(src, html).catch(showError);
		return true;
	}

	function handleImageViewerPointerDown(event: PointerEvent) {
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		const target = event.currentTarget as HTMLElement;
		imageViewerPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		target.setPointerCapture(event.pointerId);
		if (imageViewerPointers.size === 1) {
			imageViewerGestureMoved = false;
			imageViewerStartedOnImage = event.target instanceof Element && !!event.target.closest('.image-viewer-image');
			imageViewerDragStart = { x: event.clientX, y: event.clientY };
			imageViewerPanStart = { ...imageViewerPan };
		} else if (imageViewerPointers.size === 2) {
			const [a, b] = [...imageViewerPointers.values()];
			const rect = target.querySelector('.image-viewer-image')!.getBoundingClientRect();
			const origin = { x: (rect.left + rect.right) / 2 - imageViewerPan.x, y: (rect.top + rect.bottom) / 2 - imageViewerPan.y };
			imageViewerPinchStart = {
				distance: Math.hypot(b.x - a.x, b.y - a.y) || 1,
				zoom: imageViewerZoom,
				center: { x: (a.x + b.x) / 2 - origin.x, y: (a.y + b.y) / 2 - origin.y },
				pan: { ...imageViewerPan }
			};
			imageViewerGestureMoved = true;
		}
		isImageViewerPanning = imageViewerPointers.size > 1 || imageViewerZoom > 1;
	}

	function handleImageViewerPointerMove(event: PointerEvent) {
		if (!imageViewerPointers.has(event.pointerId)) return;
		imageViewerPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		if (imageViewerPointers.size >= 2 && imageViewerPinchStart) {
			const [a, b] = [...imageViewerPointers.values()];
			const rect = (event.currentTarget as HTMLElement).querySelector('.image-viewer-image')!.getBoundingClientRect();
			const center = { x: (a.x + b.x) / 2 - ((rect.left + rect.right) / 2 - imageViewerPan.x), y: (a.y + b.y) / 2 - ((rect.top + rect.bottom) / 2 - imageViewerPan.y) };
			const zoom = Math.min(IMAGE_VIEWER_MAX_ZOOM, Math.max(IMAGE_VIEWER_MIN_ZOOM,
				imageViewerPinchStart.zoom * Math.hypot(b.x - a.x, b.y - a.y) / imageViewerPinchStart.distance));
			const ratio = zoom / imageViewerPinchStart.zoom;
			imageViewerZoom = zoom;
			imageViewerPan = {
				x: center.x - (imageViewerPinchStart.center.x - imageViewerPinchStart.pan.x) * ratio,
				y: center.y - (imageViewerPinchStart.center.y - imageViewerPinchStart.pan.y) * ratio
			};
		} else if (imageViewerPointers.size === 1 && imageViewerZoom > 1) {
			if (Math.abs(event.clientX - imageViewerDragStart.x) > 4 || Math.abs(event.clientY - imageViewerDragStart.y) > 4) imageViewerGestureMoved = true;
			imageViewerPan = { x: imageViewerPanStart.x + event.clientX - imageViewerDragStart.x, y: imageViewerPanStart.y + event.clientY - imageViewerDragStart.y };
		}
	}

	function handleImageViewerPointerUp(event: PointerEvent) {
		imageViewerPointers.delete(event.pointerId);
		imageViewerPinchStart = null;
		const remaining = [...imageViewerPointers.values()][0];
		if (remaining) {
			imageViewerDragStart = { ...remaining };
			imageViewerPanStart = { ...imageViewerPan };
		} else if (imageViewerZoom <= 1) {
			imageViewerPan = { x: 0, y: 0 };
		}
		isImageViewerPanning = !!remaining && imageViewerZoom > 1;
		const target = event.currentTarget as HTMLElement;
		if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
	}

	function handleImageViewerStageClick(event: MouseEvent) {
		// A drag can synthesize a click after pointer capture is released. Never
		// treat that gesture, or any click on the image itself, as a close action.
		if (imageViewerGestureMoved) {
			imageViewerGestureMoved = false;
			return;
		}
		if (imageViewerStartedOnImage) {
			imageViewerStartedOnImage = false;
			return;
		}
		if (event.target instanceof Element && event.target.closest('.image-viewer-image')) return;
		if (event.target === event.currentTarget) closeImageViewer();
	}

	function handleImageViewerWheel(event: WheelEvent) {
		event.preventDefault();
		setImageViewerZoom(imageViewerZoom + (event.deltaY > 0 ? -0.15 : 0.15));
	}

	const colors = [
		{ name: 'Default', value: 'var(--text-main)' },
		{ name: 'Gray', value: 'var(--color-gray)' },
		{ name: 'Brown', value: 'var(--color-brown)' },
		{ name: 'Orange', value: 'var(--color-orange)' },
		{ name: 'Yellow', value: 'var(--color-yellow)' },
		{ name: 'Green', value: 'var(--color-green)' },
		{ name: 'Blue', value: 'var(--color-blue)' },
		{ name: 'Purple', value: 'var(--color-purple)' },
		{ name: 'Pink', value: 'var(--color-pink)' },
		{ name: 'Red', value: 'var(--color-red)' }
	];

	const highlights = [
		{ name: 'Default', value: 'transparent' },
		{ name: 'Gray background', value: 'var(--bg-gray)' },
		{ name: 'Brown background', value: 'var(--bg-brown)' },
		{ name: 'Orange background', value: 'var(--bg-orange)' },
		{ name: 'Yellow background', value: 'var(--bg-yellow)' },
		{ name: 'Green background', value: 'var(--bg-green)' },
		{ name: 'Blue background', value: 'var(--bg-blue)' },
		{ name: 'Purple background', value: 'var(--bg-purple)' },
		{ name: 'Pink background', value: 'var(--bg-pink)' },
		{ name: 'Red background', value: 'var(--bg-red)' }
	];

	function safeUnsetColor(ed: any) {
		if (!ed) return;
		const { state } = ed;
		const { selection, schema } = state;
		const textStyleType = schema.marks.textStyle;
		if (!textStyleType) return;

		if (selection.empty) {
			const fromPos = selection.$from;
			const styleMark = state.tr.storedMarks?.find((m: any) => m.type === textStyleType) || fromPos.marks().find((m: any) => m.type === textStyleType);
			if (styleMark) {
				const newAttrs = { ...styleMark.attrs, color: null };
				const hasOtherAttrs = Object.entries(newAttrs).some(([k, v]) => k !== 'color' && !!v);
				if (hasOtherAttrs) {
					ed.chain().focus().setMark('textStyle', newAttrs).run();
				} else {
					ed.chain().focus().unsetMark('textStyle', { extendEmptyMarkRange: true }).run();
				}
			}
		} else {
			const { from, to } = selection;
			const tr = state.tr;
			tr.doc.nodesBetween(from, to, (node: any, pos: number) => {
				if (node.isText) {
					const trimmedFrom = Math.max(pos, from);
					const trimmedTo = Math.min(pos + node.nodeSize, to);
					const mark = node.marks.find((m: any) => m.type === textStyleType);
					if (mark) {
						const newAttrs = { ...mark.attrs, color: null };
						const hasOtherAttrs = Object.entries(newAttrs).some(([k, v]) => k !== 'color' && !!v);
						if (hasOtherAttrs) {
							tr.addMark(trimmedFrom, trimmedTo, textStyleType.create(newAttrs));
						} else {
							tr.removeMark(trimmedFrom, trimmedTo, textStyleType);
						}
					}
				}
			});
			ed.view.dispatch(tr);
			ed.commands.focus();
		}
	}


	// Details is Tiptap's MIT-licensed toggle node. The summary remains a native
	// <summary> for accessibility while this attribute gives us Notion-style H1-H3
	// visual variants.
	const ToggleHeading = Details.extend({
		addKeyboardShortcuts() {
			return {
				...this.parent?.(),
				Enter: () => insertParagraphBesideToggleHeading(this.editor.view)
			};
		},
		addAttributes() {
			return {
				...(this.parent?.() ?? {}),
				level: {
					default: 1,
					parseHTML: (element) => Number(element.getAttribute('data-heading-level')) || 1,
					renderHTML: (attributes) => ({ 'data-heading-level': attributes.level })
				}
			};
		},
		addNodeView() {
			return ({ editor, getPos, node, HTMLAttributes }) => {
				const dom = document.createElement('div');
				const attributes = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
					'data-type': this.name
				});
				Object.entries(attributes).forEach(([name, value]) => dom.setAttribute(name, String(value)));

				const toggle = document.createElement('button');
				toggle.type = 'button';
				toggle.contentEditable = 'false';
				const content = document.createElement('div');
				dom.append(toggle, content);

				let currentNode = node;
				const renderToggleButton = (isOpen: boolean) => {
					dom.classList.toggle('is-open', isOpen);
					this.options.renderToggleButton({ element: toggle, isOpen, node: currentNode });
					toggle.setAttribute('aria-expanded', String(isOpen));
				};
				const toggleOpenState = () => {
					if (!isLockRequestInFlight && typeof getPos === 'function') {
						const position = getPos();
						if (typeof position !== 'number') return;
						const current = editor.state.doc.nodeAt(position);
						if (current?.type !== this.type) return;
						const transaction = editor.state.tr.setNodeMarkup(position, undefined, {
							...current.attrs,
							open: !current.attrs.open
						});
						editor.view.dispatch(transaction);
						if (isLocked) triggerAutosave(JSON.stringify(editor.getJSON()), { allowWhenLocked: true });
						return;
					}
				};
				const handleLockedSummaryClick = (event: MouseEvent) => {
					if (editor.isEditable) return;
					const target = event.target;
					if (!(target instanceof Element) || !target.closest('summary')) return;
					if (target.closest('a, button, [role="button"]')) return;
					event.preventDefault();
					event.stopPropagation();
					toggleOpenState();
				};

				dom.setAttribute('data-heading-level', String(node.attrs.level));
				renderToggleButton(Boolean(node.attrs.open));
				content.addEventListener('click', handleLockedSummaryClick);
				toggle.addEventListener('mousedown', (event) => event.preventDefault());
				toggle.addEventListener('click', (event) => {
					event.stopPropagation();
					toggleOpenState();
				});

				return {
					dom,
					contentDOM: content,
					stopEvent: (event) => event.target instanceof Node && toggle.contains(event.target),
					ignoreMutation(mutation) {
						if (mutation.type === 'selection') return false;
						const target = mutation.target;
						return toggle.contains(target) || !dom.contains(target) || dom === target;
					},
					update: (updatedNode) => {
						if (updatedNode.type !== this.type) return false;
						currentNode = updatedNode;
						dom.setAttribute('data-heading-level', String(updatedNode.attrs.level));
						renderToggleButton(Boolean(updatedNode.attrs.open));
						return true;
					},
					destroy: () => {
						content.removeEventListener('click', handleLockedSummaryClick);
					}
				};
			};
		}
	});

	const ArabicTextDirection = Extension.create({
		name: 'arabicTextDirection',
		addProseMirrorPlugins() {
			return [
				new Plugin({
					props: {
						decorations: (state) => {
							const decorations: Decoration[] = [];

							state.doc.descendants((node, position) => {
								if (node.type.name === 'poetry' && containsArabic(node.textContent)) {
									let verseLine = 0;
									node.forEach((line, offset) => {
										const empty = !line.textContent.trim();
										const className = empty ? 'poetry-stanza-break' :
											verseLine++ % 2 === 0 ? 'poetry-verse-first' : 'poetry-verse-second';
										if (empty) verseLine = 0;
										const from = position + 1 + offset;
										decorations.push(Decoration.node(from, from + line.nodeSize, { class: className }));
									});
								}
								if (node.isTextblock && containsArabic(node.textContent)) {
									decorations.push(
										Decoration.node(position, position + node.nodeSize, {
											dir: 'rtl',
											class: 'arabic-text-block'
										})
									);
								}

								if (node.type.name === 'blockquote' && containsArabic(node.textContent)) {
									decorations.push(
										Decoration.node(position, position + node.nodeSize, {
											class: 'arabic-quote'
										})
									);
								}
							});

							return DecorationSet.create(state.doc, decorations);
						}
					}
				})
			];
		}
	});

	function setToggleHeading(editor: Editor, range: { from: number; to: number }, level: 1 | 2 | 3) {
		editor
			.chain()
			.focus()
			.deleteRange(range)
			.command(({ tr }) => {
				const selectionFrom = tr.selection.$from;
				if (!selectionFrom.parent.isTextblock || selectionFrom.depth === 0) return false;

				const blockPos = selectionFrom.before(selectionFrom.depth);
				const block = tr.doc.nodeAt(blockPos);
				if (!block?.isTextblock) return false;

				const { schema } = tr.doc.type;
				const summary = schema.nodes.detailsSummary.create(null, block.content);
				const body = schema.nodes.detailsContent.create(null, schema.nodes.paragraph.create());
				const toggle = schema.nodes.details.create({ level }, [summary, body]);
				const summaryCursor = blockPos + 2 + summary.content.size;

				tr.replaceWith(blockPos, blockPos + block.nodeSize, toggle);
				tr.setSelection(TextSelection.create(tr.doc, summaryCursor));
				return true;
			})
			.run();
	}

	function updateToggleCount(document: ProseMirrorNode) {
		let count = 0;
		let openCount = 0;
		document.descendants((node) => {
			if (node.type.name === 'details') {
				count += 1;
				if (node.attrs.open) openCount += 1;
			}
		});
		toggleCount = count;
		openToggleCount = openCount;
	}

	function setAllToggles(open: boolean) {
		if (!editor || isLocked) return;

		let transaction = editor.state.tr;
		let changed = false;
		editor.state.doc.descendants((node, position) => {
			if (node.type.name !== 'details' || node.attrs.open === open) return;
			transaction = transaction.setNodeMarkup(position, undefined, { ...node.attrs, open });
			changed = true;
		});

		if (changed) editor.view.dispatch(transaction);
	}

	function openImagePicker(range?: { from: number; to: number }) {
		if (isLocked || isImageUploading || isAttachmentUploading) return;
		imageInsertRange = range ?? null;
		imageUrl = '';
		imageError = '';
		isImagePickerOpen = true;
	}

	function closeImagePicker() {
		if (isImageUploading) return;
		isImagePickerOpen = false;
		imageInsertRange = null;
		imageError = '';
	}

	function insertImage(image: Record<string, unknown>, position?: number) {
		if (!editor) return;
		const chain = editor.chain().focus();
		if (imageInsertRange) {
			chain.deleteRange(imageInsertRange).insertContent({ type: 'image', attrs: image }).run();
		} else if (position !== undefined) {
			chain.insertContentAt(position, { type: 'image', attrs: image }).run();
		} else {
			chain.insertContent({ type: 'image', attrs: image }).run();
		}
		imageInsertRange = null;
	}

	async function uploadImage(file: File, position?: number) {
		if (await uploadPageFiles([file], 'image', position, imageInsertRange)) isImagePickerOpen = false;
	}

	function selectLocalImage() {
		if (isImageUploading || isAttachmentUploading) return;
		imageError = '';
		imageFileInput?.click();
	}

	function handleImageFileInput(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (file) void uploadImage(file);
	}

	function openAttachmentPicker(range?: { from: number; to: number }) {
		if (isLocked || isAttachmentUploading || isImageUploading) return;
		attachmentInsertRange = range ?? null;
		attachmentError = '';
		attachmentFileInput?.click();
	}

	async function uploadAttachment(file: File) {
		await uploadPageFiles([file], 'attachment', undefined, attachmentInsertRange);
	}

	async function uploadDroppedFiles(files: File[], position: number) {
		await uploadPageFiles(files, 'drop', position);
	}

	async function finishPageUploads(pageId: string) {
		const activities = pendingUploadActivities.get(pageId);
		if (!activities) return;
		pendingUploadActivities.delete(pageId);
		await Promise.allSettled([...activities].map(activity => activity.finish()));
	}

	async function uploadPageFiles(
		files: File[], source: 'image' | 'attachment' | 'drop', position?: number,
		replaceRange?: { from: number; to: number } | null
	): Promise<boolean> {
		if (isLocked || !editor || files.length === 0) return false;
		if (isImageUploading || isAttachmentUploading) {
			attachmentError = 'Wait for the current upload to finish before adding more files.';
			return false;
		}
		const targetEditor = editor;
		const pageId = data.pageRecord.id;
		let insertPosition = position ?? targetEditor.state.selection.from;
		let range = replaceRange ? { ...replaceRange } : null;
		const controller = new AbortController();
		const cancel = () => controller.abort(new Error('Upload cancelled because the page changed.'));
		const trackPosition = ({ transaction }: { transaction: Transaction }) => {
			insertPosition = transaction.mapping.map(insertPosition);
			if (range) range = { from: transaction.mapping.map(range.from), to: transaction.mapping.map(range.to) };
		};
		targetEditor.on('destroy', cancel);
		targetEditor.on('transaction', trackPosition);
		if (source === 'image') { isImageUploading = true; imageInsertRange = null; imageError = ''; }
		else { isAttachmentUploading = true; attachmentInsertRange = null; }
		attachmentError = '';
		let activity: UploadActivity | undefined;
		let inserted = false;
		const content: JSONContent[] = [];
		const failures: string[] = [];
		const reportError = (message: string) => {
			if (source === 'image') imageError = message;
			else attachmentError = message;
		};
		try {
			activity = await startUploadActivity();
			const signal = AbortSignal.any([controller.signal, activity.signal]);
			signal.throwIfAborted();
			for (const file of files) {
				try {
					let isImage = source === 'image' || (source === 'drop' && file.type.startsWith('image/'));
					const formData = new FormData();
					formData.set('pageId', pageId);
					formData.set('file', file);
					let response = await fetch(isImage ? '/api/assets' : '/api/assets/attachment', { method: 'POST', body: formData, signal });
					// Images the inline viewer cannot handle can still be attached as files.
					if (source === 'drop' && isImage && response.status === 400) {
						await response.arrayBuffer();
						isImage = false;
						response = await fetch('/api/assets/attachment', { method: 'POST', body: formData, signal });
					}
					const result = await response.json();
					if (!response.ok || !result.success) {
						throw new Error(result.error || `Unable to upload ${file.name || 'file'}`);
					}

					if (isImage && result.image) {
						content.push({ type: 'image', attrs: result.image });
					} else if (!isImage && result.attachment) {
						content.push({ type: 'fileAttachment', attrs: result.attachment });
					} else {
						throw new Error(`Unable to upload ${file.name || 'file'}`);
					}
				} catch (error) {
					signal.throwIfAborted();
					const reason = error instanceof Error ? error.message : 'Unable to upload';
					failures.push(`${file.name || 'File'}: ${reason}`);
				}
			}

			signal.throwIfAborted();
			if (editor !== targetEditor || data.pageRecord.id !== pageId || targetEditor.isDestroyed || isLocked) {
				throw new Error('Upload cancelled because the page changed or was locked.');
			}
			if (content.length > 0) {
				const activities = pendingUploadActivities.get(pageId) ?? new Set<UploadActivity>();
				activities.add(activity);
				pendingUploadActivities.set(pageId, activities);
				const chain = targetEditor.chain().focus();
				if (range) chain.deleteRange(range).insertContent(content);
				else chain.insertContentAt(Math.max(0, Math.min(insertPosition, targetEditor.state.doc.content.size)), content);
				inserted = chain.run();
				if (!inserted) {
					activities.delete(activity);
					throw new Error('Unable to insert the uploaded files.');
				}
				// The captured page now owns these files; save it before releasing protection.
				targetEditor.off('destroy', cancel);
				if (!(await flushPendingSave())) {
					reportError('Files uploaded, but the page could not be saved. Retry saving before cleaning uploads.');
					return false;
				}
			}
			if (failures.length > 0) reportError(failures.join(' · '));
			return inserted;
		} catch (error) {
			reportError(error instanceof Error ? error.message : 'Unable to upload files');
			return false;
		} finally {
			targetEditor.off('destroy', cancel);
			targetEditor.off('transaction', trackPosition);
			if (activity && !inserted) await activity.finish().catch(() => {});
			if (source === 'image') isImageUploading = false;
			else isAttachmentUploading = false;
		}
	}

	function handleAttachmentFileInput(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (file) void uploadAttachment(file);
	}

	function insertRemoteImage() {
		const value = imageUrl.trim();
		try {
			const parsed = new URL(value);
			if (parsed.protocol !== 'https:') throw new Error('Image links must use HTTPS');
			insertImage({ src: parsed.href, source: 'remote', assetId: null, alt: '', title: '' });
			isImagePickerOpen = false;
			imageUrl = '';
			imageError = '';
		} catch (error) {
			imageError = error instanceof Error ? error.message : 'Enter a valid HTTPS image URL';
		}
	}

	function openLinkBookmarkPicker(
		range?: { from: number; to: number },
		existingBookmark?: { pos: number; url: string; title: string }
	) {
		if (isLocked || !editor) return;
		linkBookmarkInsertRange = range ?? null;
		linkBookmarkEditPos = existingBookmark?.pos ?? null;
		linkBookmarkUrl = existingBookmark?.url ?? '';
		linkBookmarkTitle = existingBookmark?.title ?? '';
		linkBookmarkTitleEdited = Boolean(existingBookmark);
		linkBookmarkError = '';
		isLinkBookmarkPickerOpen = true;
	}

	function updateLinkBookmarkUrl(value: string) {
		linkBookmarkUrl = value;
		if (linkBookmarkTitleEdited) return;
		const url = normalizeLinkBookmarkUrl(value);
		linkBookmarkTitle = url ? linkBookmarkHost(url) : '';
	}

	function closeLinkBookmarkPicker() {
		isLinkBookmarkPickerOpen = false;
		linkBookmarkInsertRange = null;
		linkBookmarkEditPos = null;
		linkBookmarkError = '';
	}

	function insertLinkBookmark() {
		if (!editor || isLocked) return;
		const url = normalizeLinkBookmarkUrl(linkBookmarkUrl);
		if (!url) {
			linkBookmarkError = 'Enter a valid HTTP or HTTPS URL.';
			return;
		}

		const title = linkBookmarkTitle.trim() || linkBookmarkHost(url) || 'Link';
		if (linkBookmarkEditPos !== null) {
			const existing = editor.state.doc.nodeAt(linkBookmarkEditPos);
			if (!existing || existing.type.name !== 'linkBookmark') {
				linkBookmarkError = 'This bookmark moved. Close the editor and try again.';
				return;
			}
			editor.chain().focus().command(({ tr }) => {
				tr.setNodeMarkup(linkBookmarkEditPos!, undefined, { ...existing.attrs, url, title });
				return true;
			}).run();
		} else {
			const chain = editor.chain().focus();
			if (linkBookmarkInsertRange) chain.deleteRange(linkBookmarkInsertRange);
			chain.insertContent({ type: 'linkBookmark', attrs: { url, title } }).run();
		}
		closeLinkBookmarkPicker();
	}

	function openLinkBookmarkEditor(element: Element) {
		if (!editor || isLocked) return;
		let match: { pos: number; url: string; title: string } | null = null;
		editor.state.doc.descendants((node, pos) => {
			if (node.type.name === 'linkBookmark' && editor?.view.nodeDOM(pos) === element) {
				match = { pos, url: node.attrs.url, title: node.attrs.title };
				return false;
			}
			return true;
		});
		if (match) openLinkBookmarkPicker(undefined, match);
	}

	function imageFileFrom(files: FileList | null | undefined): File | null {
		if (!files) return null;
		return Array.from(files).find((file) => file.type.startsWith('image/')) ?? null;
	}

	const slashItems = [
		{
			title: 'Text',
			description: 'Start writing with plain text.',
			searchTerms: ['text', 'p', 'paragraph', 'normal'],
			icon: Type,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).setParagraph().run();
			}
		},
		{
			title: 'Heading 1',
			description: 'Big section heading.',
			searchTerms: ['h1', 'heading', 'large'],
			icon: Heading1,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).toggleHeading({ level: 1 }).run();
			}
		},
		{
			title: 'Heading 2',
			description: 'Medium section heading.',
			searchTerms: ['h2', 'heading', 'medium'],
			icon: Heading2,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).toggleHeading({ level: 2 }).run();
			}
		},
		{
			title: 'Heading 3',
			description: 'Small section heading.',
			searchTerms: ['h3', 'heading', 'small'],
			icon: Heading3,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).toggleHeading({ level: 3 }).run();
			}
		},
		{
			title: 'Toggle Heading 1',
			description: 'Large collapsible section.',
			searchTerms: ['toggle', 'collapsible', 'details', 'h1'],
			icon: ChevronRight,
			action: (editor: Editor, range: any) => setToggleHeading(editor, range, 1)
		},
		{
			title: 'Toggle Heading 2',
			description: 'Medium collapsible section.',
			searchTerms: ['toggle', 'collapsible', 'details', 'h2'],
			icon: ChevronRight,
			action: (editor: Editor, range: any) => setToggleHeading(editor, range, 2)
		},
		{
			title: 'Toggle Heading 3',
			description: 'Small collapsible section.',
			searchTerms: ['toggle', 'collapsible', 'details', 'h3'],
			icon: ChevronRight,
			action: (editor: Editor, range: any) => setToggleHeading(editor, range, 3)
		},
		{
			title: 'Image',
			description: 'Upload an image or embed it from a link.',
			searchTerms: ['image', 'photo', 'picture', 'upload', 'embed', 'media'],
			icon: ImageIcon,
			action: (_editor: Editor, range: any) => openImagePicker(range)
		},
		{
			title: 'Link bookmark',
			description: 'Embed a URL with a custom title.',
			searchTerms: ['link', 'bookmark', 'url', 'embed', 'website'],
			icon: LinkIcon,
			action: (_editor: Editor, range: any) => openLinkBookmarkPicker(range)
		},
		{
			title: 'Bullet List',
			description: 'Create a simple bulleted list.',
			searchTerms: ['bullet', 'list', 'ul'],
			icon: List,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).toggleBulletList().run();
			}
		},
		{
			title: 'Numbered List',
			description: 'Create a list with numbering.',
			searchTerms: ['number', 'list', 'ol', 'ordered'],
			icon: ListOrdered,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).toggleOrderedList().run();
			}
		},
		{
			title: 'Blockquote',
			description: 'Capture a quote.',
			searchTerms: ['quote', 'blockquote'],
			icon: Quote,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).toggleBlockquote().run();
			}
		},
		{
			title: 'Poetry',
			description: 'Write poetry with preserved lines and stanzas.',
			searchTerms: ['poetry', 'poem', 'verse'],
			icon: Type,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).wrapIn('poetry').run();
			}
		},
		{
			title: 'Code Block',
			description: 'Write code snippets.',
			searchTerms: ['code', 'block', 'pre'],
			icon: Code,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).toggleCodeBlock().run();
			}
		},
		{
			title: 'To-do List',
			description: 'Track tasks with checkboxes.',
			searchTerms: ['todo', 'task', 'checklist', 'checkbox'],
			icon: CheckSquare,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).toggleTaskList().run();
			}
		},
		{
			title: 'Divider',
			description: 'Visually divide sections with a line.',
			searchTerms: ['divider', 'hr', 'horizontal', 'line', 'separator', 'separation'],
			icon: Minus,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).setHorizontalRule().run();
			}
		},
		{
			title: 'Table',
			description: 'Insert a simple 3x3 table.',
			searchTerms: ['table', 'grid', 'cells'],
			icon: TableIcon,
			action: (editor: Editor, range: any) => {
				editor.chain().focus().deleteRange(range).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
			}
		},
		{
			title: 'Database Table',
			description: 'Insert a data table with sorting, filtering, and typed columns.',
			searchTerms: ['database', 'table', 'grid', 'datatable', 'sort', 'filter'],
			icon: Database,
			action: (editor: Editor, range: any) => {
				editor
					.chain()
					.focus()
					.deleteRange(range)
					.insertContent({
						type: 'databaseBlock',
						attrs: {
							columns: [
								{ id: 'name', name: 'Name', type: 'text' },
								{ id: 'status', name: 'Status', type: 'status' },
								{ id: 'date', name: 'Date', type: 'date' }
							],
							rows: [
								{ id: 'row-1', name: 'Draft implementation plan', status: 'Done', date: '2026-07-19' },
								{ id: 'row-2', name: 'Build Svelte 5 component', status: 'In Progress', date: '2026-07-20' },
								{ id: 'row-3', name: 'Verify Markdown export', status: 'Todo', date: '2026-07-21' }
							],
							options: {
								status: ['Todo', 'In Progress', 'Done']
							}
						}
					})
					.run();
			}
		}
	];

	let filteredItems = $derived(
		slashItems.filter(item => {
			const query = slashQuery.toLowerCase();
			return item.title.toLowerCase().includes(query) ||
				item.searchTerms.some(term => term.includes(query));
		})
	);

	$effect(() => {
		slashSelectedIndex;
		slashQuery;
		if (!isSlashMenuOpen || !slashMenuElement) return;

		const selectedItem = slashMenuElement.querySelector<HTMLElement>('.slash-menu-item.selected');
		if (!selectedItem) return;

		const menuRect = slashMenuElement.getBoundingClientRect();
		const visibleTop = menuRect.top + slashMenuElement.clientTop;
		const visibleBottom = visibleTop + slashMenuElement.clientHeight;
		const itemRect = selectedItem.getBoundingClientRect();

		if (itemRect.top < visibleTop) {
			slashMenuElement.scrollTop -= visibleTop - itemRect.top;
		} else if (itemRect.bottom > visibleBottom) {
			slashMenuElement.scrollTop += itemRect.bottom - visibleBottom;
		}
	});

	function triggerSelectedCommand() {
		if (filteredItems.length > 0 && slashCommandCallback) {
			const item = filteredItems[slashSelectedIndex];
			slashCommandCallback({
				command: ({ editor, range }: any) => {
					item.action(editor, range);
				}
			});
		}
		isSlashMenuOpen = false;
	}

	function handleSlashItemClick(item: typeof slashItems[0]) {
		if (slashCommandCallback) {
			slashCommandCallback({
				command: ({ editor, range }: any) => {
					item.action(editor, range);
				}
			});
		}
		isSlashMenuOpen = false;
	}

	function setLink() {
		if (!editor) return;
		const previousUrl = editor.getAttributes('link').href;
		const url = window.prompt('Enter link URL:', previousUrl || 'https://');
		
		// If cancelled
		if (url === null) return;
		
		// If empty, remove link
		if (url === '') {
			editor.chain().focus().extendMarkRange('link').unsetLink().run();
			return;
		}

		editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
	}

	function handleTitleKeyDown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			(e.currentTarget as HTMLInputElement).blur();
			if (editor) {
				const firstNode = editor.state.doc.firstChild;
				if (!firstNode || (firstNode.type.name === 'paragraph' && firstNode.content.size === 0)) {
					editor.chain().focus().run();
				} else {
					editor.chain().insertContentAt(0, { type: 'paragraph' }).focus('start').run();
				}
			}
		}
	}

	// Floating block gutter states
	let activeBlockNode = $state<HTMLElement | null>(null);
	let activeBlockPosition: { pos: number; type: string } | null = null;
	let isGutterVisible = $state(false);
	let gutterTop = $state(0);
	let gutterLeft = $state(0);
	let gutterOnRight = $state(false);
	let isActionMenuOpen = $state(false);
	let openUpward = $state(false);
	let blockMenuMaxHeight = $state(380);
	let blockTypeSearchQuery = $state('');
	let blockTypeSearchInput = $state<HTMLInputElement | null>(null);
	type BlockActionType =
		| 'paragraph'
		| 'heading'
		| 'toggleHeading'
		| 'blockquote'
		| 'poetry'
		| 'codeBlock'
		| 'todoList'
		| 'bulletList'
		| 'orderedList'
		| 'divider'
		| 'table'
		| 'image'
		| 'file'
		| 'database';
	type BlockTypeSearchOption = {
		label: string;
		type: BlockActionType;
		level?: 1 | 2 | 3;
		searchTerms: string[];
	};
	const blockTypeSearchOptions: BlockTypeSearchOption[] = [
		{ label: 'Text Paragraph', type: 'paragraph', searchTerms: ['text paragraph', 'paragraph', 'text'] },
		{ label: 'Heading 1', type: 'heading', level: 1, searchTerms: ['heading 1', 'heading1', 'h1'] },
		{ label: 'Heading 2', type: 'heading', level: 2, searchTerms: ['heading 2', 'heading2', 'h2'] },
		{ label: 'Heading 3', type: 'heading', level: 3, searchTerms: ['heading 3', 'heading3', 'h3'] },
		{ label: 'Toggle Heading 1', type: 'toggleHeading', level: 1, searchTerms: ['toggle heading 1', 'toggleheading1', 'toggle 1', 'th1'] },
		{ label: 'Toggle Heading 2', type: 'toggleHeading', level: 2, searchTerms: ['toggle heading 2', 'toggleheading2', 'toggle 2', 'th2'] },
		{ label: 'Toggle Heading 3', type: 'toggleHeading', level: 3, searchTerms: ['toggle heading 3', 'toggleheading3', 'toggle 3', 'th3'] },
		{ label: 'Image', type: 'image', searchTerms: ['image', 'picture'] },
		{ label: 'File', type: 'file', searchTerms: ['file', 'attachment', 'document', 'upload'] },
		{ label: 'Bullet List', type: 'bulletList', searchTerms: ['bullet list', 'bullets'] },
		{ label: 'Numbered List', type: 'orderedList', searchTerms: ['numbered list', 'ordered list', 'numbered', 'ordered'] },
		{ label: 'Quote Block', type: 'blockquote', searchTerms: ['quote block', 'quote', 'blockquote'] },
		{ label: 'Poetry', type: 'poetry', searchTerms: ['poetry', 'poem', 'verse'] },
		{ label: 'Code Block', type: 'codeBlock', searchTerms: ['code block', 'code'] },
		{ label: 'To-do List', type: 'todoList', searchTerms: ['to-do list', 'todo', 'task list'] },
		{ label: 'Divider', type: 'divider', searchTerms: ['divider', 'horizontal rule', 'line', 'separator', 'separation'] },
		{ label: 'Table', type: 'table', searchTerms: ['table'] },
		{ label: 'Database Table', type: 'database', searchTerms: ['database table', 'database'] }
	];
	const GUTTER_HIT_SLOP = 36;
	let gutterHideTimeout: ReturnType<typeof setTimeout> | null = null;

	$effect(() => {
		if (!isActionMenuOpen) {
			blockTypeSearchQuery = '';
			return;
		}

		requestAnimationFrame(() => blockTypeSearchInput?.focus());
	});

	$effect(() => {
		const currentEditor = editor;
		const target = activeBlockNode;
		const open = isActionMenuOpen;
		if (!currentEditor || currentEditor.isDestroyed) return;
		const block = open && target ? getActiveBlock() : null;
		// Transaction listeners read and update their own UI state. Those reads
		// must not become dependencies of this block-highlight effect.
		untrack(() => currentEditor.view.dispatch(currentEditor.state.tr
			.setMeta(blockMenuHighlightKey, block?.pos ?? null)
			.setMeta('addToHistory', false)));
	});

	function normalizeBlockTypeSearch(value: string) {
		return value.toLowerCase().replace(/[^a-z0-9]/g, '');
	}

	function getBlockTypeSearchMatches(query = blockTypeSearchQuery) {
		const normalizedQuery = normalizeBlockTypeSearch(query);
		if (!normalizedQuery) return [];

		return blockTypeSearchOptions.filter((option) =>
			option.searchTerms.some((term) => normalizeBlockTypeSearch(term).startsWith(normalizedQuery))
		);
	}

	function isBlockTypeSearchMatch(type: BlockActionType, level?: number) {
		if (!blockTypeSearchQuery.trim()) return true;
		return getBlockTypeSearchMatches().some((option) => option.type === type && option.level === level);
	}

	function isFirstBlockTypeSearchMatch(type: BlockActionType, level?: number) {
		const firstMatch = getBlockTypeSearchMatches()[0];
		return firstMatch?.type === type && firstMatch.level === level;
	}

	function handleBlockTypeSearchInput(event: Event) {
		blockTypeSearchQuery = (event.currentTarget as HTMLInputElement).value;
	}

	function handleBlockTypeSearchKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			isActionMenuOpen = false;
			return;
		}
		if (event.key === 'Enter') {
			const match = getBlockTypeSearchMatches()[0];
			if (match) {
				event.preventDefault();
				convertActiveBlockTo(match.type, match.level);
			}
		}
	}

	function cancelGutterHide() {
		if (gutterHideTimeout === null) return;
		clearTimeout(gutterHideTimeout);
		gutterHideTimeout = null;
	}

	function scheduleGutterHide() {
		if (gutterHideTimeout !== null) return;
		gutterHideTimeout = setTimeout(() => {
			gutterHideTimeout = null;
			isGutterVisible = false;
			activeBlockNode = null;
			activeBlockPosition = null;
		}, 180);
	}
	
	// Drag state
	let dragExpandTimeout: any = null;
	let lastDragTargetDetails: HTMLElement | null = null;
	let draggedBlockIndex = $state<number | null>(null);
	let dropLineTop = $state<number | null>(null);
	// Vertical drop indicator for column creation
	let dropLineVertical = $state<{ top: number; left: number; height: number } | null>(null);
	let dropMode = $state<'vertical' | 'horizontal'>('vertical');

	/** JSON path to a block. Each entry is an index into the current node's content. */
	type BlockPath = { nodePath: number[] };
	let draggedBlockPath = $state<BlockPath | null>(null);
	let dropTargetToggle: HTMLElement | null = null;

	function clearToggleDropTarget() {
		dropTargetToggle?.classList.remove('drag-drop-inside');
		dropTargetToggle = null;
	}

	let isMobile = $state(false);

	function containsArabic(text: string) {
		return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/u.test(text);
	}

	function handleResize() {
		isMobile = typeof window !== 'undefined' ? window.innerWidth < 768 : false;
	}

	// Reset inputs when navigating between pages
	$effect(() => {
		title = data.pageRecord.title;
		iconColor = data.pageRecord.iconColor || null;
		icon = data.pageRecord.icon || '📄';
		isGutterVisible = false;
		isActionMenuOpen = false;
		isLocked = data.pageRecord.isLocked === 1;

		// Flush any pending save for the previous page immediately before switching.
		// This preserves the last edit even if the user navigates before the debounce.
		void flushPendingSave();
		
		if (editor && editorPageId !== data.pageRecord.id) {
			closeAndroidFormatting();
			if (editorPageId && autosaveController.isDirty(editorPageId)) draftsByPage.set(editorPageId, JSON.stringify(editor.getJSON()));
			if (!autosaveController.isDirty(data.pageRecord.id)) {
				autosaveController.markSaved({
					pageId: data.pageRecord.id,
					contentJson: data.pageRecord.contentJson
				}, data.pageRecord.version);
			}
			editor.destroy();
			editor = undefined;
			editorElement?.replaceChildren();
			createEditor();
			return;
		}

		if (editor && data.pageRecord) {
			if (autosaveController.isDirty(data.pageRecord.id)) return;
			const currentJson = editor.getJSON();
			const serverJsonStr = data.pageRecord.contentJson;
			let serverJson = { type: 'doc', content: [] };
			try {
				serverJson = serverJsonStr ? JSON.parse(serverJsonStr) : { type: 'doc', content: [] };
			} catch (e) {
				console.error('Failed to parse contentJson', e);
			}

			if (JSON.stringify(currentJson) !== JSON.stringify(serverJson)) {
				// Transactions update reactive editor UI state; those reads must not
				// become dependencies of this page synchronization effect.
				untrack(() => editor!.commands.setContent(serverJson, { emitUpdate: false }));
			}
			autosaveController.markSaved({ pageId: data.pageRecord.id, contentJson: serverJsonStr }, data.pageRecord.version);
		}
	});

	// Highlight and scroll to matching term if requested
	$effect(() => {
		const highlightQuery = $page.url.searchParams.get('highlight');
		if (editor && highlightQuery) {
			const targetEditor = editor;
			setTimeout(() => {
				if (!editor || editor !== targetEditor || editor.isDestroyed) return;
				const text = highlightQuery.trim();
				if (!text) return;

				// Strip the ?highlight= param from the URL immediately so refresh won't re-trigger
				const cleanUrl = window.location.pathname;
				history.replaceState({}, '', cleanUrl);

				// Find the first text node in the editor that contains the term
				let pos = -1;
				editor.state.doc.descendants((node, nodePos) => {
					if (node.isText && node.text && pos === -1) {
						const textIdx = node.text.toLowerCase().indexOf(text.toLowerCase());
						if (textIdx !== -1) {
							pos = nodePos + textIdx;
							return false;
						}
					}
				});

				if (pos !== -1) {
					if (!editor.isEditable) {
						// A read-only editor cannot focus to show a selection. Decorations are
						// view-only and do not change the saved page or its lock state.
						editor.view.dispatch(editor.state.tr.setMeta(searchHighlightKey, { from: pos, to: pos + text.length }));
						const resolved = editor.state.doc.resolve(pos);
						for (let depth = 1; depth <= resolved.depth; depth++) {
							if (resolved.node(depth).type.name !== 'details') continue;
							const details = editor.view.nodeDOM(resolved.before(depth));
							if (details instanceof HTMLElement && !details.classList.contains('is-open')) {
								details.querySelector<HTMLButtonElement>(':scope > button')?.click();
							}
						}
						setTimeout(() => {
							if (editor !== targetEditor || targetEditor.isDestroyed) return;
							const match = editorElement?.querySelector<HTMLElement>('.search-result-highlight');
							match?.scrollIntoView({ behavior: 'smooth', block: 'center' });
						}, 60);
						return;
					}
					editor.commands.focus();

					// Open any collapsed details/toggle blocks that contain this position
					const resolved = editor.state.doc.resolve(pos);
					const tr = editor.state.tr;
					let updated = false;
					for (let depth = 1; depth <= resolved.depth; depth++) {
						const node = resolved.node(depth);
						if (node.type.name === 'details' && !node.attrs.open) {
							tr.setNodeMarkup(resolved.before(depth), undefined, { ...node.attrs, open: true });
							updated = true;
						}
					}
					if (updated) editor.view.dispatch(tr);

					// Select the matching text and scroll it into view
					editor.commands.setTextSelection({ from: pos, to: pos + text.length });

					// Wait one frame for toggle expand to layout, then scroll the canvas
					setTimeout(() => {
						const sel = window.getSelection();
						if (sel && sel.rangeCount > 0) {
							const rect = sel.getRangeAt(0).getBoundingClientRect();
							const scrollContainer = editorElement?.closest('.canvas-wrapper');
							if (scrollContainer) {
								const relativeTop = rect.top - scrollContainer.getBoundingClientRect().top + scrollContainer.scrollTop;
								scrollContainer.scrollTo({ top: relativeTop - 120, behavior: 'smooth' });
							}
						}
					}, 60);
				}
			}, 200);
		}
	});

	function createEditor() {
		const linkPaste = createLinkPasteHandlers();
		// BubbleMenu v3 uses Floating UI. Its default absolute positioning is relative
		// to the editor container and can lag behind a nested scrolling canvas, which
		// makes the first selection appear away from the selected text.
		const bubbleMenuScrollTarget =
			editorElement?.closest<HTMLElement>('.canvas-wrapper') ?? window;

		let initialContent = { type: 'doc', content: [] };
		try {
			initialContent = draftsByPage.get(data.pageRecord.id)
				? JSON.parse(draftsByPage.get(data.pageRecord.id)!)
				: data.pageRecord.contentJson
				? JSON.parse(data.pageRecord.contentJson) 
				: { type: 'doc', content: [] };
		} catch (e) {
			console.error('Failed parsing initial contentJson', e);
		}

		editor = new Editor({
			element: editorElement,
			editable: !data.pageRecord.isLocked,
			extensions: [
				Extension.create({ name: 'searchResultHighlight', addProseMirrorPlugins: () => [createSearchHighlightPlugin()] }),
				Extension.create({ name: 'blockMenuHighlight', addProseMirrorPlugins: () => [createBlockMenuHighlight()] }),
				Extension.create({ name: 'todoPageGuard', addProseMirrorPlugins: () => [createTodoPageGuard()] }),
				StarterKit.configure({
					link: false,
					dropcursor: false,
					heading: {
						levels: [1, 2, 3]
					}
				}),
				Poetry,
				ImageBlock.configure({
					inline: false,
					allowBase64: false,
					resize: {
						enabled: true,
						directions: ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
						minWidth: 100,
						minHeight: 75,
						alwaysPreserveAspectRatio: true
					},
					HTMLAttributes: {
						class: 'editor-image',
						referrerpolicy: 'no-referrer'
					}
				}),
				FileAttachment,
				ToggleHeading.configure({
					persist: true
				}),
				PreserveDetailsLevel,
				DetailsClipboard,
				ArabicTextDirection,
				DetailsSummary,
				DetailsContent.extend({ addNodeView: () => null }),
				ColumnLayout,
				Column,
				DatabaseBlock,
				LinkBookmark,
				TextStyle,
				Color,
				Highlight.configure({ multicolor: true }),
				TiptapLink.configure({
					openOnClick: false,
					HTMLAttributes: {
						class: 'editor-link'
					}
				}),
				TaskList,
				TaskItem.configure({
					nested: true,
					onReadOnlyChecked: (node: ProseMirrorNode, checked: boolean, givenPos?: number) => {
						if (!editor) return false;

						let position: number | null = typeof givenPos === 'number' ? givenPos : null;
						if (position === null) {
							let equivalentPosition: number | null = null;
							let equivalentMatches = 0;
							editor.state.doc.descendants((candidate, candidatePosition) => {
								if (candidate === node) {
									position = candidatePosition;
									return false;
								}
								if (candidate.type === node.type && candidate.eq(node)) {
									equivalentPosition = candidatePosition;
									equivalentMatches += 1;
								}
								return true;
							});

							if (position === null && equivalentMatches === 1) position = equivalentPosition;
						}

						if (position === null) return false;

						const currentNode = editor.state.doc.nodeAt(position);
						if (!currentNode || currentNode.type.name !== 'taskItem') return false;

						editor.view.dispatch(editor.state.tr.setNodeMarkup(position, undefined, {
							...currentNode.attrs,
							checked
						}).setMeta(TASK_INTERACTION_META, true));
						triggerAutosave(JSON.stringify(editor.getJSON()), { allowWhenLocked: true });
						void flushPendingSave();

						return true;
					}
				}),
				TiptapTable.configure({
					resizable: true,
					// Keep the resize affordance easy to grab without allowing columns
					// to collapse into unusable slivers.
					handleWidth: 8,
					cellMinWidth: 72
				}),
				TableRow,
				TableHeader,
				TableCell,
				BubbleMenu.configure({
					element: bubbleMenuElement,
					shouldShow: ({ state }) => !hasNativeFormatting && !isLocked && state.selection instanceof TextSelection && !state.selection.empty,
					// Do not debounce the first selection: its rect is the anchor for this menu.
					updateDelay: 0,
					resizeDelay: 0,
					options: {
						placement: 'top',
						strategy: 'fixed',
						offset: 8,
						inline: true,
						scrollTarget: bubbleMenuScrollTarget
					}
				}),
				Commands.configure({
					suggestion: {
						char: '/',
						allow: ({ state }) => todoPageListCount(state.doc) === 0,
						render: () => {
							return {
								onStart: (props) => {
									isSlashMenuOpen = true;
									slashQuery = props.query;
									slashSelectedIndex = 0;
									slashCommandCallback = props.command;

									if (props.clientRect && editorElement) {
										const rect = props.clientRect();
										if (rect) {
											positionSlashMenu(rect);
										}
									}
								},
								onUpdate: (props) => {
									slashQuery = props.query;
									slashSelectedIndex = 0;
									slashCommandCallback = props.command;

									if (props.clientRect && editorElement) {
										const rect = props.clientRect();
										if (rect) {
											positionSlashMenu(rect);
										}
									}
								},
								onKeyDown: (props) => {
									if (props.event.key === 'ArrowUp') {
										slashSelectedIndex = (slashSelectedIndex - 1 + filteredItems.length) % filteredItems.length;
										return true;
									}
									if (props.event.key === 'ArrowDown') {
										slashSelectedIndex = (slashSelectedIndex + 1) % filteredItems.length;
										return true;
									}
									if (props.event.key === 'Enter') {
										triggerSelectedCommand();
										return true;
									}
									if (props.event.key === 'Escape') {
										isSlashMenuOpen = false;
										return true;
									}
									return false;
								},
								onExit: () => {
									isSlashMenuOpen = false;
									slashCommandCallback = null;
								}
							};
						}
					}
				})
			],
			content: initialContent,
				editorProps: {
					attributes: {
						class: 'tiptap-content-canvas'
					},
					transformPasted: linkPaste.transformPasted,
					handlePaste: (view, event, slice) => {
						if (isLocked) return false;
						const file = imageFileFrom(event.clipboardData?.files);
						if (file) {
							// Keep the editor block and asset reference when pasting within Aporia.
							if (slice.content.childCount === 1 && slice.content.firstChild?.type.name === 'image' &&
								event.clipboardData?.getData('text/html').includes('data-aporia-image-copy=')) return false;
							event.preventDefault();
							void uploadImage(file, view.state.selection.from);
							return true;
						}

						return linkPaste.handlePaste(view, event, slice);
					},
					handleDOMEvents: {
						copy: (view, event) => {
							const { selection } = view.state;
							if (imageViewer || !(selection instanceof NodeSelection) || selection.node.type.name !== 'image') return false;
							const { dom } = view.serializeForClipboard(selection.content());
							dom.querySelector('img')?.setAttribute('data-aporia-image-copy', 'true');
							return copyImage(event, selection.node.attrs.src, dom.innerHTML);
						},
						beforeinput: handleToggleHeadingBeforeInput,
						click: (view, event) => {
							if (isLocked) return false;
							const target = event.target;
							if (!(target instanceof Element)) return false;
							const bookmark = target.closest('a[data-link-bookmark]');
							if (!bookmark || !view.dom.contains(bookmark)) return false;
							event.preventDefault();
							event.stopPropagation();
							openLinkBookmarkEditor(bookmark);
							return true;
						}
					},
					handleDrop: (view, event, _slice, moved) => {
						if (isLocked || moved) return false;
						const files = Array.from(event.dataTransfer?.files ?? []);
						if (files.length === 0) return false;
						event.preventDefault();
						const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
						void uploadDroppedFiles(files, position);
						return true;
					}
				},
			onSelectionUpdate: handleEditorSelectionUpdate,
			onTransaction: ({ transaction }) => {
				editorRevision += 1;
				if (activeBlockPosition && transaction.docChanged) {
					const mapped = transaction.mapping.mapResult(activeBlockPosition.pos, 1);
					activeBlockPosition = mapped.deleted ? null : { ...activeBlockPosition, pos: mapped.pos };
				}
				androidFormattingSelectionTracker.map(transaction);
				syncNativeFormattingSelection();
			},
			onUpdate: ({ editor, transaction }) => {
				canUndo = editor.can().undo();
				const jsonContent = editor.getJSON();
				const jsonStr = JSON.stringify(jsonContent);
				updateToggleCount(editor.state.doc);
				triggerAutosave(jsonStr);

				if (transaction?.getMeta(TASK_INTERACTION_META)) {
					void flushPendingSave();
				}
			}
		});
		canUndo = editor.can().undo();
		updateToggleCount(editor.state.doc);

		editorPageId = data.pageRecord.id;
	}

	$effect(() => {
		const shouldBeEditable = !isLocked && !isLockRequestInFlight;
		if (editor && editor.isEditable !== shouldBeEditable) {
			editor.setEditable(shouldBeEditable, false);
			if (!shouldBeEditable) {
				editor.commands.blur();
				if (typeof window !== 'undefined') {
					window.getSelection()?.removeAllRanges();
				}
			}
		}
		if (isLocked || isLockRequestInFlight) {
			closeAndroidFormatting();
			isIconPickerOpen = false;
			isColorMenuOpen = false;
			isSlashMenuOpen = false;
			isGutterVisible = false;
			activeBlockNode = null;
			isTableHovered = false;
			activeTableNode = null;
			activeCellNode = null;
			isColMenuOpen = false;
			isRowMenuOpen = false;
		}
	});

	const ImageBlock = TiptapImage.extend({
		addAttributes() {
			return {
				...(this.parent?.() ?? {}),
				source: {
					default: 'remote',
					parseHTML: (element) => element.getAttribute('data-source') || 'remote',
					renderHTML: (attributes) => ({ 'data-source': attributes.source })
				},
				assetId: {
					default: null,
					parseHTML: (element) => element.getAttribute('data-asset-id'),
					renderHTML: (attributes) => attributes.assetId ? ({ 'data-asset-id': attributes.assetId }) : ({})
				},
				shareId: { default: null }
			};
		},
		addNodeView() {
			if (!this.options.resize || !this.options.resize.enabled || typeof document === 'undefined') {
				return null;
			}

			const { directions, minWidth, minHeight, alwaysPreserveAspectRatio } = this.options.resize;

			return ({ node, getPos, HTMLAttributes, editor }) => {
				const element = document.createElement('img');
				element.draggable = false;

				const mergedAttributes = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes);
				Object.entries(mergedAttributes).forEach(([key, value]) => {
					if (value == null || key === 'width' || key === 'height') return;
					element.setAttribute(key, String(value));
				});

				if (mergedAttributes.src != null) element.src = String(mergedAttributes.src);

				const getContainingBlockWidth = () => {
					const container = element.parentElement?.parentElement;
					const containingBlock = container?.parentElement;
					return containingBlock && containingBlock.clientWidth > 0 ? containingBlock.clientWidth : Infinity;
				};

				const constrainToContainingBlock = (width: number, height: number) =>
					constrainImageSizeToWidth({ width, height }, getContainingBlockWidth());

				const nodeView = new ResizableNodeView({
					element,
					editor,
					node,
					getPos,
					onResize: (width, height) => {
						const constrained = constrainToContainingBlock(width, height);
						element.style.width = `${constrained.width}px`;
						element.style.height = `${constrained.height}px`;
					},
					onCommit: (width, height) => {
						const constrained = constrainToContainingBlock(width, height);
						const pos = getPos();
						if (pos === undefined) return;

						this.editor
							.chain()
							.setNodeSelection(pos)
							.updateAttributes(this.name, constrained)
							.run();
					},
					onUpdate: (updatedNode) => updatedNode.type === node.type,
					options: {
						directions: directions as ResizableNodeViewDirection[] | undefined,
						min: {
							width: minWidth,
							height: minHeight
						},
						preserveAspectRatio: alwaysPreserveAspectRatio === true
					}
				});

				const dom = nodeView.dom as HTMLElement;
				dom.style.visibility = 'hidden';
				dom.style.pointerEvents = 'none';

				const applyInitialConstraint = () => {
					const width = typeof node.attrs.width === 'number' && node.attrs.width > 0 ? node.attrs.width : element.offsetWidth;
					const height = typeof node.attrs.height === 'number' && node.attrs.height > 0 ? node.attrs.height : element.offsetHeight;
					if (width <= 0 || height <= 0) return;

					const hasStoredSize = (typeof node.attrs.width === 'number' && node.attrs.width > 0) ||
						(typeof node.attrs.height === 'number' && node.attrs.height > 0);
					const maxWidth = getContainingBlockWidth();
					const initialMaxWidth = hasStoredSize ? maxWidth : Math.min(maxWidth, 560);
					const constrained = constrainImageSizeToWidth({ width, height }, initialMaxWidth);
					if (constrained.width !== width || constrained.height !== height) {
						element.style.width = `${constrained.width}px`;
						element.style.height = `${constrained.height}px`;
					}
				};

				element.onload = () => {
					applyInitialConstraint();
					dom.style.visibility = '';
					dom.style.pointerEvents = '';
				};
				queueMicrotask(applyInitialConstraint);

				return nodeView;
			};
		}
	});

	onMount(() => {
		const formattingWindow = window as FormattingWindow;
		hasNativeFormatting = !!formattingWindow.AporiaFormatting;
		const nativeFormatting = { open: openAndroidFormatting, close: closeAndroidFormatting };
		formattingWindow.__APORIA_FORMATTING__ = nativeFormatting;
		formattingWindow.AporiaFormatting?.setPanelOpen(false);
		formattingWindow.AporiaFormatting?.setSelectionAvailable(false);
		document.addEventListener('selectionchange', syncNativeFormattingSelection);
		document.addEventListener('focusin', handleAndroidFormattingFocusIn);
		document.addEventListener('pointerdown', handleAndroidFormattingPointerDown, true);
		autosaveController.markSaved({
			pageId: data.pageRecord.id,
			contentJson: data.pageRecord.contentJson
		}, data.pageRecord.version);
		createEditor();
		const handlePageHide = () => {
			void flushPendingSave({ keepalive: true });
		};
		const handleEditorFlushRequest = (event: Event) => {
			const detail = (event as CustomEvent<{
				pageId: string;
				purpose: 'share' | 'cleanup';
				handled: boolean;
				resolve: (saved: boolean) => void;
			}>).detail;
			if (!detail || detail.pageId !== data.pageRecord.id) return;
			detail.handled = true;
			const canCleanUploads = () => !isImageUploading && !isAttachmentUploading &&
				![...draftsByPage.keys()].some((pageId) => autosaveController.hasConflict(pageId));
			if (detail.purpose === 'cleanup' && !canCleanUploads()) {
				detail.resolve(false);
				return;
			}
			void flushPendingSave().then(
				(saved) => detail.resolve(saved && (detail.purpose !== 'cleanup' || canCleanUploads())),
				() => detail.resolve(false)
			);
		};

		// Listen to global mousemoves to position the floating gutter block handle
		window.addEventListener('mousemove', handleMouseMove);
		window.addEventListener('click', handleGlobalClick);
		window.addEventListener('dragover', handleDragOver, { capture: true });
		window.addEventListener('dragenter', handleFileDragEnter, { capture: true });
		window.addEventListener('dragleave', handleFileDragLeave, { capture: true });
		window.addEventListener('dragover', handleFileDragOver, { capture: true });
		window.addEventListener('drop', handleFileDrop, { capture: true });
		window.addEventListener('drop', handleDrop, { capture: true });
		window.addEventListener('dragend', handleDragEnd, { capture: true });
		
		handleResize();
		editorElement?.addEventListener('dblclick', handleEditorImageClick);
		window.addEventListener('keydown', handleImageViewerKeydown);
		window.addEventListener('popstate', handleImageViewerPopstate);
		window.addEventListener('keydown', handlePageLockShortcut);
		window.addEventListener('resize', handleResize);
		window.addEventListener('pagehide', handlePageHide);
		window.addEventListener('aporia-flush-page', handleEditorFlushRequest);

		return () => {
			document.removeEventListener('selectionchange', syncNativeFormattingSelection);
			document.removeEventListener('focusin', handleAndroidFormattingFocusIn);
			document.removeEventListener('pointerdown', handleAndroidFormattingPointerDown, true);
			androidFormattingSelectionTracker.clear();
			nativeEditorSelectionActive = false;
			if (formattingWindow.__APORIA_FORMATTING__ === nativeFormatting) delete formattingWindow.__APORIA_FORMATTING__;
			formattingWindow.AporiaFormatting?.setSelectionAvailable(false);
			window.removeEventListener('pagehide', handlePageHide);
			window.removeEventListener('aporia-flush-page', handleEditorFlushRequest);
		};
	});

	onDestroy(() => {
		stopBlockDragScroll();
		cancelGutterHide();
		closeAndroidFormatting();
		void flushPendingSave({ keepalive: true }).finally(() => {
			for (const activities of pendingUploadActivities.values()) {
				for (const activity of activities) activity.abandon();
			}
			pendingUploadActivities.clear();
		});
		autosaveController.destroy();
		if (editor) {
			editor.destroy();
		}
		if (typeof window !== 'undefined') {
			window.removeEventListener('mousemove', handleMouseMove);
			window.removeEventListener('click', handleGlobalClick);
			window.removeEventListener('dragover', handleDragOver, { capture: true });
			window.removeEventListener('dragenter', handleFileDragEnter, { capture: true });
			window.removeEventListener('dragleave', handleFileDragLeave, { capture: true });
			window.removeEventListener('dragover', handleFileDragOver, { capture: true });
			window.removeEventListener('drop', handleFileDrop, { capture: true });
			window.removeEventListener('drop', handleDrop, { capture: true });
			window.removeEventListener('dragend', handleDragEnd, { capture: true });
			editorElement?.removeEventListener('dblclick', handleEditorImageClick);
			window.removeEventListener('keydown', handleImageViewerKeydown);
			clearTimeout(imageCopyErrorTimer);
			window.removeEventListener('popstate', handleImageViewerPopstate);
			window.removeEventListener('keydown', handlePageLockShortcut);
			window.removeEventListener('resize', handleResize);
			document.body.classList.remove('image-viewer-open');
		}
	});

	function getBlockGutterAnchor(block: Element) {
		const anchor = block.matches('[data-type="details"]')
			? block.querySelector<HTMLElement>('summary')
			: block.matches('.task-list-wrapper')
				? block.querySelector<HTMLElement>('.task-list-header:not(.is-hidden)')
				: null;
		const directionBlock = anchor ?? (block.matches('p, h1, h2, h3, h4, h5, h6')
			? block
			: block.querySelector('p, h1, h2, h3, h4, h5, h6, summary'));
		const onRight = directionBlock?.classList.contains('arabic-text-block') ?? false;
		const rect = (anchor ?? block).getBoundingClientRect();
		const horizontalRect = block.matches('[data-type="poetry"]') && block.parentElement
			? block.parentElement.getBoundingClientRect()
			: rect;
		// Checklist items have their own handles immediately to the left of the
		// list. Keep the whole-list handle in a separate, reachable gutter.
		const listHandleOffset = block.matches('.task-list-wrapper') ? 24 : 0;
		return { rect, onRight, left: onRight ? horizontalRect.right + 8 : horizontalRect.left - 28 - listHandleOffset };
	}

	function handleMouseMove(e: MouseEvent) {
		if (!editorElement || !editor || isActionMenuOpen) return;
		if (isLocked) {
			cancelGutterHide();
			isGutterVisible = false;
			activeBlockNode = null;
			isTableHovered = false;
			activeTableNode = null;
			activeCellNode = null;
			isColMenuOpen = false;
			isRowMenuOpen = false;
			return;
		}

		const editorRect = editorElement.getBoundingClientRect();
		const target = e.target as HTMLElement;
		if (target.closest('.block-gutter')) {
			cancelGutterHide();
			return;
		}

		// Ignore database tables for simple table handles
		const dbBlock = target.closest('.database-block-nodeview, .database-block') || target.closest('table.database-table');
		if (dbBlock) {
			cancelGutterHide();
			isGutterVisible = false;
			isTableHovered = false;
			activeTableNode = null;
			activeCellNode = null;
			return;
		}

		// If we are already hovering a table, check if mouse is still near it
		if (activeTableNode && isTableHovered && !activeTableNode.closest('.database-block-nodeview, .database-block') && !activeTableNode.classList.contains('database-table')) {
			const rect = activeTableNode.getBoundingClientRect();
			// Keep the handles alive while the pointer crosses the small gap around
			// the table, to make the menu easy to reach.
			const isNearTable = 
				e.clientX >= rect.left - 30 &&
				e.clientX <= rect.right + 30 &&
				e.clientY >= rect.top - 30 &&
				e.clientY <= rect.bottom + 30;
			
			if (isNearTable) {
				cancelGutterHide();
				isGutterVisible = false;
				// Update handles to currently hovered cell inside table
				const cell = target.closest('td, th') as HTMLElement | null;
				if (cell) {
					activeCellNode = cell;
					const cellRect = cell.getBoundingClientRect();
					columnHandlePosition = {
						left: cellRect.left - editorRect.left + (cellRect.width / 2) - 12,
						top: rect.top - editorRect.top - 12
					};
					rowHandlePosition = {
						left: rect.left - editorRect.left - 12,
						top: cellRect.top - editorRect.top + (cellRect.height / 2) - 12
					};
				}
				return;
			}
		}

		// Check if mouse is hovering over a simple table cell (td/th)
		const cell = target.closest('td, th') as HTMLElement | null;
		const table = cell?.closest('table') as HTMLTableElement | null;

		if (table && cell && !table.closest('.database-block-nodeview, .database-block') && !table.classList.contains('database-table')) {
			activeTableNode = table;
			activeCellNode = cell;
			const tableRect = table.getBoundingClientRect();
			const cellRect = cell.getBoundingClientRect();
			
			// Position column handle centered above the cell
			columnHandlePosition = {
				left: cellRect.left - editorRect.left + (cellRect.width / 2) - 12,
				top: tableRect.top - editorRect.top - 12
			};
			
			// Position row handle centered to the left of the cell
			rowHandlePosition = {
				left: tableRect.left - editorRect.left - 12,
				top: cellRect.top - editorRect.top + (cellRect.height / 2) - 12
			};

			isTableHovered = true;
			isGutterVisible = false;
			return;
		} else {
			isTableHovered = false;
			activeTableNode = null;
			activeCellNode = null;
			if (target.closest('table')) {
				cancelGutterHide();
				isGutterVisible = false;
				return;
			}
		}
		// otherwise the wrapper's bounding rect matches first and steals the hit.
		const allBlocks = Array.from(editorElement.querySelectorAll(
			'.ProseMirror > *, .ProseMirror [data-type="detailsContent"] > *, .ProseMirror [data-type="column"] > *'
		)).filter(node => {
			const el = node as HTMLElement;
			return !el.matches('[data-type="columnLayout"], [data-type="column"], [data-type="detailsContent"], [data-type="detailsSummary"]');
		});
		const blocksAtY = allBlocks.filter(node => {
			const rect = node.getBoundingClientRect();
			return e.clientY >= rect.top - 2 &&
				e.clientY <= rect.bottom + 2;
		});
		const blockAtPointer = blocksAtY.find(node => {
			const rect = node.getBoundingClientRect();
			return e.clientX >= rect.left && e.clientX <= rect.right;
		});
		// Details contains both the parent toggle and its editable children. Prefer
		// the direct child under the pointer so its dots can turn it into a quote,
		// list, or another supported block type.
		const nestedBlockAtPointer = blocksAtY.find(node => {
			const rect = node.matches('[data-type="poetry"]')
				? node.parentElement!.getBoundingClientRect()
				: node.getBoundingClientRect();
			return node.parentElement?.matches('[data-type="detailsContent"]') &&
				e.clientX >= rect.left && e.clientX <= rect.right;
		});
		// A nested block's gutter sits outside its own rectangle, where an
		// enclosing toggle can still contain the pointer. Prefer the closest
		// gutter anchor there so moving onto the six dots keeps the nested target.
		const blockAtGutter = blocksAtY
			.map(node => {
				const { left } = getBlockGutterAnchor(node);
				return {
					node,
					distance: Math.abs(e.clientX - left)
				};
			})
			.filter(({ distance }) => distance <= GUTTER_HIT_SLOP)
			// A toggle and its Arabic child can share an anchor. Keep the child
			// active while crossing the gap to its handle.
			.sort((a, b) => Math.abs(a.distance - b.distance) < 1
				? Number(b.node === activeBlockNode) - Number(a.node === activeBlockNode)
				: a.distance - b.distance)[0]?.node;
		const block = nestedBlockAtPointer ?? blockAtGutter ?? blockAtPointer ?? blocksAtY[0];

		if (block && block instanceof HTMLElement) {
			cancelGutterHide();
			const sameBlock = activeBlockNode === block;
			if (activeBlockNode !== block) {
				const found = findActiveBlock(editor.state.doc, editor.view, block);
				activeBlockPosition = found ? { pos: found.pos, type: found.node.type.name } : null;
			}
			activeBlockNode = block;
			const { rect, onRight, left } = getBlockGutterAnchor(block);
			const taskItem = block.matches('.task-list-wrapper')
				? target.closest<HTMLElement>('li[data-type="taskItem"]')
				: null;
			if (taskItem && block.contains(taskItem)) {
				const itemRect = taskItem.getBoundingClientRect();
				gutterTop = itemRect.top - editorRect.top + Math.min(itemRect.height, 24) / 2 - 12;
			} else if (!sameBlock || !block.matches('.task-list-wrapper')) {
				gutterTop = rect.top - editorRect.top + (rect.height / 2) - 12;
			}
			gutterLeft = left - editorRect.left;
			gutterOnRight = onRight;
			isGutterVisible = true;
		} else {
			scheduleGutterHide();
		}
	}

	function handleGlobalClick(e: MouseEvent) {
		const target = e.target as HTMLElement;
		if (!target.closest('.block-gutter') && !target.closest('.block-action-menu')) {
			isActionMenuOpen = false;
		}
		if (!target.closest('.color-picker-dropdown') && !target.closest('.bubble-color-btn')) {
			isColorMenuOpen = false;
		}
		if (!target.closest('.table-handle-menu') && !target.closest('.table-col-handle') && !target.closest('.table-row-handle')) {
			isColMenuOpen = false;
			isRowMenuOpen = false;
		}
	}

	function handleEditorImageClick(event: MouseEvent) {
		const target = event.target;
		if (!(target instanceof HTMLImageElement)) return;
		const image = target.closest<HTMLImageElement>('img.editor-image');
		if (!image) return;

		// Keep the image selectable in the editor while opening a full-size preview
		// from the same click, like Notion.
		openImageViewer(image);
	}

	async function flushPendingSave(options: { keepalive?: boolean } = {}): Promise<boolean> {
		return autosaveController.flush(options);
	}

	async function savePageContent(
		save: { pageId: string; contentJson: string; expectedVersion?: string },
		options: { keepalive?: boolean } = {}
	): Promise<{ success: boolean; version?: string; conflict?: boolean }> {
		const controller = new AbortController();
		const timeoutId = setTimeout(() => controller.abort(), 5000);
		try {
			const response = await fetch(`/api/pages/${save.pageId}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ contentJson: save.contentJson, expectedVersion: save.expectedVersion }),
				keepalive: options.keepalive,
				signal: controller.signal
			});
			const result = await response.json();
			if (response.ok && result.success === true) {
				if (draftsByPage.get(save.pageId) === save.contentJson) {
					draftsByPage.delete(save.pageId);
					await finishPageUploads(save.pageId);
				}
				return { success: true, version: result.version };
			}
			return { success: false, conflict: [404, 409, 423].includes(response.status) || result.conflict === true };
		} catch (err) {
			console.error('Autosave failed:', err);
			return { success: false };
		} finally {
			clearTimeout(timeoutId);
		}
	}

	function triggerAutosave(contentJson: string, options: { allowWhenLocked?: boolean } = {}) {
		// Prevent normal editor transactions from queueing content updates while
		// locked. Task checkbox and toggle handlers opt in explicitly above.
		if (isLocked && !options.allowWhenLocked) {
			return;
		}
		// Capture page ID immediately so a navigation mid-debounce can't corrupt another page.
		draftsByPage.set(data.pageRecord.id, contentJson);
		autosaveController.queue({ pageId: data.pageRecord.id, contentJson });
	}

	async function reloadSavedPage() {
		await invalidateAll();
		if (!editor) return;
		const saved = data.pageRecord.contentJson ? JSON.parse(data.pageRecord.contentJson) : { type: 'doc', content: [] };
		editor.commands.setContent(saved, { emitUpdate: false });
		draftsByPage.delete(data.pageRecord.id);
		await finishPageUploads(data.pageRecord.id);
		autosaveController.markSaved({ pageId: data.pageRecord.id, contentJson: data.pageRecord.contentJson }, data.pageRecord.version);
		autosaveStatus = 'idle';
	}

	let titleForm: HTMLFormElement;
	let iconForm: HTMLFormElement;

	function handleTitleBlur() {
		if (title !== data.pageRecord.title) {
			setFormExpectedVersion(titleForm);
			titleForm.requestSubmit();
		}
	}

	// ==========================================================================
	// BLOCK MANIPULATION ACTIONS
	// ==========================================================================

	function getBlockPathForElement(block: HTMLElement): BlockPath | null {
		if (!editor) return null;
		let position: number | null = null;
		editor.state.doc.descendants((node, pos) => {
			if (editor?.view.nodeDOM(pos) === block) {
				position = pos;
				return false;
			}
			return true;
		});
		if (position === null) return null;
		const resolved = editor.state.doc.resolve(position);
		const nodePath: number[] = [];
		for (let depth = 0; depth <= resolved.depth; depth += 1) {
			nodePath.push(resolved.index(depth));
		}
		return { nodePath };
	}

	function getActiveBlockPath(): BlockPath | null {
		return activeBlockNode ? getBlockPathForElement(activeBlockNode) : null;
	}

	function sameBlockPath(a: BlockPath, b: BlockPath): boolean {
		return a.nodePath.length === b.nodePath.length &&
			a.nodePath.every((index, i) => index === b.nodePath[i]);
	}

	function getJsonLocation(root: any[], path: BlockPath) {
		let container = root;
		for (let i = 0; i < path.nodePath.length - 1; i += 1) {
			container = container?.[path.nodePath[i]]?.content;
		}
		const index = path.nodePath[path.nodePath.length - 1];
		return Array.isArray(container) ? { container, index } : null;
	}

	function getContainingColumnLayoutPath(root: any[], path: BlockPath): BlockPath | null {
		if (path.nodePath.length < 3) return null;
		const layoutPath = { nodePath: path.nodePath.slice(0, -2) };
		const layout = getJsonLocation(root, layoutPath);
		return layout?.container[layout.index]?.type === 'columnLayout' ? layoutPath : null;
	}

	function getDragTargetBlock(e: DragEvent): { block: HTMLElement; placement: 'before' | 'after' | 'auto' } | null {
		if (!editorElement) return null;
		const candidates = Array.from(editorElement.querySelectorAll(
			'.ProseMirror > *, .ProseMirror [data-type="detailsContent"] > *, .ProseMirror [data-type="column"] > *'
		)).filter((node): node is HTMLElement => {
			if (!(node instanceof HTMLElement)) return false;
			return !node.matches('[data-type="columnLayout"], [data-type="column"], [data-type="detailsContent"], [data-type="detailsSummary"]');
		});
		// Give block boundaries a usable drop area, including the margins between
		// blocks. Check these before an enclosing toggle's interior.
		const boundary = candidates.flatMap(block => {
			const rect = block.getBoundingClientRect();
			if (e.clientX < rect.left || e.clientX > rect.right) return [];
			return [
				{ block, placement: 'before' as const, distance: Math.abs(e.clientY - rect.top), outside: e.clientY < rect.top },
				{ block, placement: 'after' as const, distance: Math.abs(e.clientY - rect.bottom), outside: e.clientY > rect.bottom }
			];
		}).filter(edge => edge.distance <= (edge.outside ? 20 : 8))
			.sort((a, b) => a.distance - b.distance)[0];
		if (boundary) return { block: boundary.block, placement: boundary.placement };

		const atPointer = candidates.filter(node => {
			const rect = node.getBoundingClientRect();
			return e.clientY >= rect.top && e.clientY <= rect.bottom &&
				e.clientX >= rect.left && e.clientX <= rect.right;
		});
		const block = atPointer.find(node => node.parentElement?.matches('[data-type="detailsContent"]')) ?? atPointer[0];
		return block ? { block, placement: 'auto' } : null;
	}

	function deleteActiveBlock() {
		if (!editor || !activeBlockNode) return;
		const activeBlock = getActiveBlock();
		if (!activeBlock) return;
		editor.commands.deleteRange({ from: activeBlock.pos, to: activeBlock.pos + activeBlock.node.nodeSize });
		editor.commands.focus();

		isActionMenuOpen = false;
		isGutterVisible = false;
	}

	function duplicateActiveBlock() {
		if (!editor || !activeBlockNode) return;
		const path = getActiveBlockPath();
		if (!path) return;

		const docJson: any = JSON.parse(JSON.stringify(editor.getJSON()));
		const location = getJsonLocation(docJson.content, path);
		const container = location?.container;
		const index = location?.index ?? -1;

		if (container?.[index]) {
			container.splice(index + 1, 0, JSON.parse(JSON.stringify(container[index])));
			editor.commands.setContent(docJson, { emitUpdate: true });
		}

		isActionMenuOpen = false;
		isGutterVisible = false;
	}

	function turnActiveBlockIntoToggleHeading(level: 1 | 2 | 3) {
		if (!editor || !activeBlockNode) return;
		const activeBlock = getActiveBlock();
		if (!activeBlock) return;

		// Changing the level of an existing toggle must only update its attribute.
		// Rebuilding it would turn the nested blocks into a new, empty toggle body.
		if (activeBlock.node.type.name === 'details') {
			editor.chain().focus().command(({ tr }) => {
				tr.setMeta('toggleHeadingLevelChange', true);
				tr.setNodeMarkup(activeBlock.pos, undefined, {
					...activeBlock.node.attrs,
					level
				});
				return true;
			}).run();
			return;
		}

		const { pos, node: activeNode } = activeBlock;

		const { schema } = editor.state;
		const summaryContent = activeNode.isTextblock
			? activeNode.content
			: activeNode.textContent
				? schema.text(activeNode.textContent)
				: undefined;
		const summary = schema.nodes.detailsSummary.create(null, summaryContent);
		const content = schema.nodes.detailsContent.create(null, schema.nodes.paragraph.create());
		const toggle = schema.nodes.details.create({ level }, [summary, content]);
		const cursorPosition = pos + 2 + summary.content.size;

		editor
			.chain()
			.focus()
			.command(({ tr }) => {
				tr.replaceWith(pos, pos + activeNode.nodeSize, toggle);
				return true;
			})
			.setTextSelection(cursorPosition)
			.run();
	}

	function getActiveBlock(): { pos: number; node: NonNullable<ReturnType<Editor['state']['doc']['nodeAt']>> } | null {
		if (!editor || !activeBlockNode) return null;
		return findActiveBlock(editor.state.doc, editor.view, activeBlockNode, activeBlockPosition);
	}

	function selectActiveBlockContent(type: BlockActionType): boolean {
		if (!editor) return false;
		const activeBlock = getActiveBlock();
		if (!activeBlock) return false;
		if (activeBlock.node.type.name === 'poetry' && type !== 'poetry') {
			return unwrapPoetryBlock(editor, activeBlock.pos);
		}

		// Find the first editable text position inside the exact node selected by
		// its gutter. This works for nested quotes, lists, and toggle children.
		const selection = Selection.findFrom(editor.state.doc.resolve(activeBlock.pos), 1, true);
		if (!selection) return false;
		editor.view.dispatch(editor.state.tr.setSelection(selection));
		return true;
	}

	function convertActiveBlockTo(
		type: BlockActionType,
		level?: number
	) {
		if (!editor || !activeBlockNode) return;
		editor.commands.focus();

		const activeBlock = getActiveBlock();
		if (activeBlock && (type === 'poetry' || type === 'blockquote') &&
			(activeBlock.node.type.name === 'poetry' || activeBlock.node.type.name === 'blockquote')) {
			convertBlockWrapper(editor, activeBlock.pos, type);
			isActionMenuOpen = false;
			isGutterVisible = false;
			return;
		}

		if (type === 'toggleHeading' && level) {
			turnActiveBlockIntoToggleHeading(level as 1 | 2 | 3);
		} else if (type === 'image') {
			if (activeBlock) {
				const range = { from: activeBlock.pos, to: activeBlock.pos + activeBlock.node.nodeSize };
				openImagePicker(range);
			} else {
				openImagePicker();
			}
		} else if (type === 'file') {
			const range = activeBlock
				? { from: activeBlock.pos, to: activeBlock.pos + activeBlock.node.nodeSize }
				: undefined;
			openAttachmentPicker(range);
		} else if (type === 'database') {
			if (activeBlock) {
				const range = { from: activeBlock.pos, to: activeBlock.pos + activeBlock.node.nodeSize };
				editor
					.chain()
					.focus()
					.deleteRange(range)
					.insertContent({
						type: 'databaseBlock',
						attrs: {
							columns: [
								{ id: 'name', name: 'Name', type: 'text' },
								{ id: 'status', name: 'Status', type: 'status' },
								{ id: 'date', name: 'Date', type: 'date' }
							],
							rows: [
								{ id: 'row-1', name: 'Draft implementation plan', status: 'Done', date: '2026-07-19' },
								{ id: 'row-2', name: 'Build Svelte 5 component', status: 'In Progress', date: '2026-07-20' },
								{ id: 'row-3', name: 'Verify Markdown export', status: 'Todo', date: '2026-07-21' }
							],
							options: {
								status: ['Todo', 'In Progress', 'Done']
							}
						}
					})
					.run();
			}
		} else if (!selectActiveBlockContent(type)) {
			return;
		} else if (type === 'paragraph') {
			// "Text paragraph" means removing a quote wrapper, not merely changing
			// its already-paragraph child into another paragraph.
			if (editor.isActive('poetry')) {
				editor.commands.lift('poetry');
			} else if (editor.isActive('blockquote')) {
				editor.commands.toggleBlockquote();
			} else {
				editor.commands.setParagraph();
			}
		} else if (type === 'heading' && level) {
			editor.commands.toggleHeading({ level: level as any });
		} else if (type === 'bulletList') {
			editor.commands.toggleBulletList();
		} else if (type === 'orderedList') {
			editor.commands.toggleOrderedList();
		} else if (type === 'blockquote') {
			convertSelectedParagraphs(editor, 'blockquote', editor.state.selection);
		} else if (type === 'poetry') {
			convertSelectedParagraphs(editor, 'poetry', editor.state.selection);
		} else if (type === 'codeBlock') {
			editor.commands.toggleCodeBlock();
		} else if (type === 'todoList') {
			editor.commands.toggleTaskList();
		} else if (type === 'divider') {
			editor.commands.setHorizontalRule();
		} else if (type === 'table') {
			editor.commands.insertTable({ rows: 3, cols: 3, withHeaderRow: true });
		}

		isActionMenuOpen = false;
		isGutterVisible = false;
	}

	// ==========================================================================
	// DRAG & DROP REORDERING HANDLERS
	// ==========================================================================

	function handleDragStart(e: DragEvent) {
		if (!activeBlockNode) return;
		const path = getActiveBlockPath();
		if (!path) return;

		// For compatibility with existing vertical drop, also store top-level index
		draggedBlockIndex = path.nodePath[0];
		draggedBlockPath = path;
		
		activeBlockNode.classList.add('block-dragging');
		
		if (e.dataTransfer) {
			e.dataTransfer.effectAllowed = 'move';
			e.dataTransfer.setDragImage(activeBlockNode, 10, 10);
			e.dataTransfer.setData('application/aporia-block-path', JSON.stringify(path));
		}
	}

	function handleDragEnd() {
		stopBlockDragScroll();
		draggedBlockIndex = null;
		draggedBlockPath = null;
		fileDragDepth = 0;
		isFileDropActive = false;
		dropLineTop = null;
		dropLineVertical = null;
		dropMode = 'vertical';
		clearToggleDropTarget();
		isGutterVisible = false;
		clearTimeout(dragExpandTimeout);
		lastDragTargetDetails = null;
	}

	function isFileDrag(event: DragEvent) {
		return Array.from(event.dataTransfer?.types ?? []).includes('Files') ||
			(event.dataTransfer?.files.length ?? 0) > 0;
	}

	function handleFileDragEnter(event: DragEvent) {
		if (!isFileDrag(event) || isLocked) return;
		fileDragDepth += 1;
		isFileDropActive = true;
	}

	function handleFileDragLeave(event: DragEvent) {
		if (!isFileDrag(event)) return;
		fileDragDepth = Math.max(0, fileDragDepth - 1);
		if (fileDragDepth === 0) isFileDropActive = false;
	}

	function handleFileDragOver(event: DragEvent) {
		if (!isFileDrag(event)) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = isLocked ? 'none' : 'copy';
		isFileDropActive = !isLocked;
	}

	function handleFileDrop(event: DragEvent) {
		const files = Array.from(event.dataTransfer?.files ?? []);
		if (files.length === 0) return;
		event.preventDefault();
		event.stopPropagation();
		fileDragDepth = 0;
		isFileDropActive = false;
		if (isLocked || !editor) return;

		const position = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ??
			editor.state.doc.content.size;
		void uploadDroppedFiles(files, position);
	}

	/** Edge detection threshold in px — how close to left/right edge triggers column mode */
	const COLUMN_EDGE_THRESHOLD = 80;
	const MAX_COLUMNS = 5;
	const DRAG_SCROLL_EDGE = 80;
	const DRAG_SCROLL_MAX_SPEED = 18;
	let dragScrollFrame: number | null = null;
	let dragScrollY = 0;

	function stopBlockDragScroll() {
		if (dragScrollFrame !== null) cancelAnimationFrame(dragScrollFrame);
		dragScrollFrame = null;
	}

	function updateBlockDragScroll(clientY: number) {
		dragScrollY = clientY;
		if (dragScrollFrame !== null) return;
		const container = editorElement?.closest<HTMLElement>('.canvas-wrapper');
		if (!container) return;

		const scroll = () => {
			const rect = container.getBoundingClientRect();
			const top = Math.max(0, rect.top);
			const bottom = Math.min(window.innerHeight, rect.bottom);
			const edge = Math.min(DRAG_SCROLL_EDGE, (bottom - top) / 2);
			let speed = 0;
			if (edge > 0 && dragScrollY < top + edge) {
				speed = -DRAG_SCROLL_MAX_SPEED * Math.min(1, (top + edge - dragScrollY) / edge);
			} else if (edge > 0 && dragScrollY > bottom - edge) {
				speed = DRAG_SCROLL_MAX_SPEED * Math.min(1, (dragScrollY - bottom + edge) / edge);
			}
			if (speed === 0) {
				dragScrollFrame = null;
				return;
			}
			container.scrollTop += speed;
			dragScrollFrame = requestAnimationFrame(scroll);
		};
		dragScrollFrame = requestAnimationFrame(scroll);
	}

	function blockDropLineY(block: HTMLElement, placement: 'before' | 'after') {
		const rect = block.getBoundingClientRect();
		const neighbor = placement === 'before' ? block.previousElementSibling : block.nextElementSibling;
		const edge = placement === 'before' ? rect.top : rect.bottom;
		if (!neighbor) return edge;
		const neighborRect = neighbor.getBoundingClientRect();
		const neighborEdge = placement === 'before' ? neighborRect.bottom : neighborRect.top;
		return (edge + neighborEdge) / 2;
	}

	function handleDragOver(e: DragEvent) {
		if (draggedBlockIndex === null || !editorElement) return;
		e.preventDefault();
		e.stopPropagation();
		updateBlockDragScroll(e.clientY);

		const editorRect = editorElement.getBoundingClientRect();

		const target = getDragTargetBlock(e);
		const targetBlock = target?.block;
		
		if (!targetBlock) { 
			clearToggleDropTarget();
			dropLineTop = null; 
			dropLineVertical = null; 
			clearTimeout(dragExpandTimeout);
			lastDragTargetDetails = null;
			return; 
		}

		// Expand details toggle on hover
		if (targetBlock.matches('[data-type="details"]') && target.placement === 'auto') {
			if (lastDragTargetDetails !== targetBlock) {
				clearTimeout(dragExpandTimeout);
				lastDragTargetDetails = targetBlock;
				if (!targetBlock.classList.contains('is-open')) {
					dragExpandTimeout = setTimeout(() => {
						if (lastDragTargetDetails === targetBlock) {
							targetBlock.querySelector('button')?.click();
						}
					}, 500);
				}
			}
		} else {
			clearTimeout(dragExpandTimeout);
			lastDragTargetDetails = null;
		}

		const targetPath = getBlockPathForElement(targetBlock);
		if (!targetPath || !draggedBlockPath || sameBlockPath(targetPath, draggedBlockPath)) {
			clearToggleDropTarget();
			dropLineTop = null;
			dropLineVertical = null;
			return;
		}

		// Dropping directly on a toggle heading means "put this block inside".
		// The normal above/below line here makes it too easy to create a sibling.
		if (targetBlock.matches('[data-type="details"]') && target.placement === 'auto') {
			clearToggleDropTarget();
			dropTargetToggle = targetBlock;
			dropTargetToggle.classList.add('drag-drop-inside');
			dropMode = 'vertical';
			dropLineTop = null;
			dropLineVertical = null;
			return;
		}
		clearToggleDropTarget();
		const rect = targetBlock.getBoundingClientRect();
		if (target.placement !== 'auto') {
			dropMode = 'vertical';
			dropLineVertical = null;
			dropLineTop = blockDropLineY(targetBlock, target.placement) - editorRect.top;
			return;
		}
		const relativeX = e.clientX - rect.left;
		const relativeY = e.clientY - rect.top;

		// Check if cursor is near the left or right edge → horizontal column drop
		const isNearLeftEdge = relativeX < COLUMN_EDGE_THRESHOLD;
		const isNearRightEdge = relativeX > (rect.width - COLUMN_EDGE_THRESHOLD);

		if (isNearLeftEdge || isNearRightEdge) {
			// Check column count limit: if target is already a columnLayout, count existing columns
			const docJson = editor?.getJSON();
			const layoutPath = docJson?.content && getContainingColumnLayoutPath(docJson.content, targetPath);
			const layoutLocation = layoutPath && docJson?.content
				? getJsonLocation(docJson.content, layoutPath)
				: null;
			const targetLayout = layoutLocation?.container[layoutLocation.index];
			if (targetLayout?.type === 'columnLayout' && (targetLayout.content?.length || 0) >= MAX_COLUMNS) {
				// Already at max columns, fall through to vertical mode
			} else {
				// Show vertical drop indicator
				dropMode = 'horizontal';
				dropLineTop = null;
				const lineLeft = isNearLeftEdge
					? rect.left - editorRect.left
					: rect.right - editorRect.left;
				dropLineVertical = {
					top: rect.top - editorRect.top,
					left: lineLeft,
					height: rect.height
				};
				return;
			}
		}

		// Default: vertical (above/below) drop mode
		dropMode = 'vertical';
		dropLineVertical = null;
		if (relativeY < rect.height / 2) {
			dropLineTop = blockDropLineY(targetBlock, 'before') - editorRect.top;
		} else {
			dropLineTop = blockDropLineY(targetBlock, 'after') - editorRect.top;
		}
	}

	/** Remove empty columns and unwrap layouts that no longer need a row. */
	function normalizeColumnLayouts(nodes: any[]): any[] {
		const normalized: any[] = [];
		for (const node of nodes) {
			if (node.content) node.content = normalizeColumnLayouts(node.content);
			if (node.type !== 'columnLayout') {
				normalized.push(node);
				continue;
			}
			node.content = (node.content || []).filter((column: any) => column.content?.length);
			if (node.content.length === 0) continue;
			if (node.content.length === 1) normalized.push(...(node.content[0].content || []));
			else normalized.push(node);
		}
		return normalized;
	}

	function extractBlockByPath(docContent: any[], path: BlockPath): any {
		const location = getJsonLocation(docContent, path);
		return location ? location.container.splice(location.index, 1)[0] : undefined;
	}

	function adjustPathAfterRemoval(path: BlockPath, removed: BlockPath): BlockPath {
		const removedParent = removed.nodePath.slice(0, -1);
		if (path.nodePath.length <= removedParent.length ||
			!removedParent.every((index, i) => index === path.nodePath[i])) return path;
		const nodePath = [...path.nodePath];
		const removedIndex = removed.nodePath.at(-1)!;
		const targetIndex = nodePath[removedParent.length];
		if (removedIndex < targetIndex) nodePath[removedParent.length] -= 1;
		return { nodePath };
	}

	function handleDrop(e: DragEvent) {
		if (draggedBlockPath === null || !editor || !editorElement) return;
		e.preventDefault();
		e.stopPropagation();

		const target = getDragTargetBlock(e);
		const targetBlock = target?.block;

		if (!targetBlock) { handleDragEnd(); return; }
		const targetPath = getBlockPathForElement(targetBlock);
		if (!targetPath || sameBlockPath(targetPath, draggedBlockPath)) { handleDragEnd(); return; }
		// A block cannot be dropped into one of its own descendants.
		if (targetPath.nodePath.length > draggedBlockPath.nodePath.length &&
			draggedBlockPath.nodePath.every((index, i) => index === targetPath.nodePath[i])) {
			handleDragEnd();
			return;
		}

		const docJson: any = editor.getJSON();
		if (!docJson.content) { handleDragEnd(); return; }

		// Extract first, then adjust the target path if both blocks shared a container.
		const draggedBlock = extractBlockByPath(docJson.content, draggedBlockPath);
		if (!draggedBlock) { handleDragEnd(); return; }
		const adjustedTargetPath = adjustPathAfterRemoval(targetPath, draggedBlockPath);

		if (dropMode === 'horizontal') {
			// === COLUMN DROP: Place blocks side-by-side ===
			const rect = targetBlock.getBoundingClientRect();
			const relativeX = e.clientX - rect.left;
			const isLeftSide = relativeX < COLUMN_EDGE_THRESHOLD;

			const targetLocation = getJsonLocation(docJson.content, adjustedTargetPath);
			if (!targetLocation) { handleDragEnd(); return; }
			const targetNode = targetLocation.container[targetLocation.index];
			const layoutPath = getContainingColumnLayoutPath(docJson.content, adjustedTargetPath);
			const layoutLocation = layoutPath ? getJsonLocation(docJson.content, layoutPath) : null;
			const containingLayout = layoutLocation?.container[layoutLocation.index];

			if (containingLayout) {
				if ((containingLayout.content?.length || 0) < MAX_COLUMNS) {
					const newCol = { type: 'column', content: [draggedBlock] };
					if (isLeftSide) {
						containingLayout.content!.unshift(newCol);
					} else {
						containingLayout.content!.push(newCol);
					}
				}
			} else {
				const colA = { type: 'column', content: [targetNode] };
				const colB = { type: 'column', content: [draggedBlock] };
				const layout = {
					type: 'columnLayout',
					content: isLeftSide ? [colB, colA] : [colA, colB]
				};
				targetLocation.container[targetLocation.index] = layout;
			}

			docJson.content = normalizeColumnLayouts(docJson.content);
			editor.commands.setContent(docJson, { emitUpdate: true });
		} else {
			// === VERTICAL DROP: Standard above/below reorder ===
			const targetLocation = getJsonLocation(docJson.content, adjustedTargetPath);
			if (!targetLocation) { handleDragEnd(); return; }
			const targetNode = targetLocation.container[targetLocation.index];

			if (targetNode?.type === 'details' && target.placement === 'auto') {
				const detailsContent = targetNode.content?.find((node: any) => node.type === 'detailsContent');
				if (!detailsContent) { handleDragEnd(); return; }
				detailsContent.content ??= [];
				detailsContent.content.push(draggedBlock);
				targetNode.attrs = { ...targetNode.attrs, open: true };
			} else {
				const rect = targetBlock.getBoundingClientRect();
				const relativeY = e.clientY - rect.top;
				const isInsertBefore = target.placement === 'before' || (target.placement === 'auto' && relativeY < rect.height / 2);
				const insertIndex = targetLocation.index + (isInsertBefore ? 0 : 1);
				targetLocation.container.splice(insertIndex, 0, draggedBlock);
			}
			docJson.content = normalizeColumnLayouts(docJson.content);

			editor.commands.setContent(docJson, { emitUpdate: true });
		}

		handleDragEnd();
	}
</script>

{#if androidFormattingSession && editor && !isLocked}
	<AndroidFormattingSheet {editor} session={androidFormattingSession} {colors} {highlights}
		onvisible={() => (window as FormattingWindow).AporiaFormatting?.setPanelVisible?.(true)} onclose={closeAndroidFormatting}
		onbookmark={() => { closeAndroidFormatting(); openLinkBookmarkPicker(); }} />
{/if}

<svelte:head>
	<title>{title || 'Untitled'} - Aporia</title>
</svelte:head>

<article class="editor-page">
	{#if isFileDropActive && !isLocked}
		<div class="file-drop-overlay" aria-hidden="true">
			<div class="file-drop-highlight">
				<strong>Drop files to upload</strong>
				<span>Images and documents will be added to this page</span>
			</div>
		</div>
	{/if}

	<!-- Combined save status and page lock controls -->
	<div class="page-status-controls">
		{#if autosaveStatus === 'saving' || autosaveStatus === 'error'}
			<div
				class="autosave-indicator"
				class:status-saving={autosaveStatus === 'saving'}
				class:status-error={autosaveStatus === 'error'}
				role="status"
				aria-label={autosaveStatus === 'error' ? 'Save failed' : 'Saving'}
			>
				<CloudLightning size={isMobile ? 22 : 18} />
			</div>
		{/if}
		{#if autosaveStatus === 'conflict' && autosaveController.hasConflict(data.pageRecord.id)}
			<div class="save-conflict" role="alert">
				<span>This page changed elsewhere. Your draft is still here; copy anything you need before reloading.</span>
				<button type="button" onclick={reloadSavedPage}>Reload saved page</button>
			</div>
		{/if}
		<div class="page-lock-controls floating-control-pill">
			{#if isMobile && !isLocked}
				<button
					type="button"
					class="page-undo-btn"
					disabled={!canUndo}
					onclick={() => editor?.chain().focus().undo().run()}
					title="Undo"
					aria-label="Undo"
				>
					<Undo2 size={22} />
				</button>
			{/if}
			<button
				type="button"
				class="page-lock-btn"
				class:locked={isLocked}
				disabled={isLockRequestInFlight}
				onclick={togglePageLock}
				title={`${isLocked ? 'Unlock page' : 'Lock page'} (Shift+L)`}
				aria-label={isLocked ? 'Unlock page' : 'Lock page'}
				aria-pressed={isLocked}
				aria-keyshortcuts="Shift+L"
			>
				<svg width={isMobile ? 26 : 22} height={isMobile ? 26 : 22} viewBox="0 0 24 24" fill="none" aria-hidden="true">
					<path d={isLocked ? 'M7 10V7a5 5 0 0 1 10 0v3' : 'M7 10V6a5 5 0 0 1 10 0'} stroke="currentColor" stroke-width="2" stroke-linecap="round" />
					<rect x="4" y="10" width="16" height="12" rx="2" fill={isLocked ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" />
					<path d="M12 14v3" stroke={isLocked ? 'var(--bg-sidebar)' : 'currentColor'} stroke-width="2" stroke-linecap="round" />
				</svg>
			</button>
		</div>
	</div>

	<!-- Header row: Icon + Title inline -->
	<div class="page-header-row">
		<!-- Page Icon emoji picker input -->
		<div class="page-icon-wrapper" class:locked={isLocked || isLockRequestInFlight}>
			<!-- Clickable Icon button -->
			<button 
				type="button" 
				class="icon-btn-picker" 
				disabled={isLocked || isLockRequestInFlight}
				onclick={() => isIconPickerOpen = !isIconPickerOpen}
				title="Change page icon"
			>
				<PageIcon icon={icon} color={iconColor} size={28} className="main-page-icon" />
			</button>

			<form 
				bind:this={iconForm}
				method="POST" 
				action="?/changeIcon" 
				use:enhance
				class="icon-form"
			>
				<input type="hidden" name="icon" value={icon} />
				<input type="hidden" name="iconColor" value={iconColor || ''} />
				<input type="hidden" name="expectedVersion" value={data.pageRecord.version} />
			</form>

			{#if isIconPickerOpen && !isLockRequestInFlight}
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<div class="icon-picker-overlay" onclick={() => isIconPickerOpen = false}></div>
				<div class="icon-picker-popover">
					<div class="icon-picker-search">
						<input 
							type="text" 
							placeholder="Paste custom emoji..." 
							bind:value={iconInputText}
							onkeydown={(e) => {
								if (e.key === 'Enter') {
									e.preventDefault();
									selectIcon(iconInputText);
								}
							}}
						/>
						<button type="button" class="apply-emoji-btn" onclick={() => selectIcon(iconInputText)}>Apply</button>
					</div>
					<div class="icon-picker-grid">
						{#each CURATED_ICONS as curated}
							<button 
								type="button" 
								class="icon-picker-item" 
								class:active={icon === 'lucide:' + curated.name}
								onclick={() => selectIcon('lucide:' + curated.name)}
								title={curated.label}
							>
								<curated.component size={18} color={iconColor || 'currentColor'} strokeWidth={1.5} />
							</button>
						{/each}
					</div>
					<div class="icon-color-section">
						<span class="icon-color-label">Icon color</span>
						<div class="icon-color-palette" role="group" aria-label="Icon color">
							{#each ICON_COLORS as color}
								<button
									type="button"
									class="icon-color-item"
									class:active={iconColor === color.value}
									aria-label={color.label}
									aria-pressed={iconColor === color.value}
									title={color.label}
									onclick={() => selectIconColor(color.value)}
								>
									<span class="icon-color-swatch" style:background={color.value || 'var(--text-main)'}></span>
								</button>
							{/each}
						</div>
					</div>
				</div>
			{/if}
		</div>

		<!-- Page Title editor input -->
		<div class="title-row">
			<form 
				bind:this={titleForm}
				method="POST" 
				action="?/renamePage" 
				use:enhance
				class="title-form"
			>
				<input 
					type="text" 
					name="title" 
					bind:value={title} 
					onblur={handleTitleBlur}
					onkeydown={handleTitleKeyDown}
					class="page-title-input"
					dir={containsArabic(title) ? 'rtl' : 'ltr'}
					class:arabic-text-input={containsArabic(title)}
					placeholder="Untitled"
					spellcheck="false"
					disabled={isLocked || isLockRequestInFlight}
				/>
				<input type="hidden" name="expectedVersion" value={data.pageRecord.version} />
			</form>
			{#if !isLocked && toggleCount > 0}
				<div class="toggle-page-actions" aria-label="Toggle controls">
					<button
						type="button"
						class="toggle-page-action"
						onclick={() => setAllToggles(openToggleCount !== toggleCount)}
						title={openToggleCount === toggleCount ? 'Collapse all toggles' : 'Expand all toggles'}
						aria-label={openToggleCount === toggleCount ? 'Collapse all toggles' : 'Expand all toggles'}
					>
						{#if openToggleCount === toggleCount}
							<ChevronsDownUp size={18} />
						{:else}
							<ChevronsUpDown size={18} />
						{/if}
					</button>
				</div>
			{/if}
		</div>
	</div>
	
	<!-- Subpages nested within this page -->
	{#if subPages.length > 0}
		<div class="subpages-list">
			{#each subPages as subPage}
				<a href="/{subPage.id}" class="subpages-item">
							<span class="subpages-icon-wrapper">
								<PageIcon icon={subPage.icon || '📄'} color={subPage.iconColor} size={24} />
					</span>
					<span
						class="subpages-item-text"
						dir={containsArabic(subPage.title || '') ? 'rtl' : 'ltr'}
						class:arabic-text-input={containsArabic(subPage.title || '')}
					>{subPage.title || 'Untitled'}</span>
				</a>
			{/each}
		</div>
	{/if}

	<!-- Tiptap Canvas Container -->
	<div class="editor-canvas-container">
		<!-- Svelte-rendered drop line indicators (immune to ProseMirror DOM re-renders) -->
		{#if dropLineTop !== null}
			<div class="drop-line-indicator" style="top: {dropLineTop}px;"></div>
		{/if}
		{#if dropLineVertical !== null}
			<div class="drop-line-indicator-vertical" style="top: {dropLineVertical.top}px; left: {dropLineVertical.left}px; height: {dropLineVertical.height}px;"></div>
		{/if}
		<!-- Floating Block Gutter Handles (Moved inside the relative canvas wrapper container) -->
		{#if isGutterVisible && !isMobile && !isLocked}
			<div 
				class="block-gutter" 
				style="top: {gutterTop}px; left: {gutterLeft}px;"
			>
				<div 
					class="gutter-btn drag-btn" 
					role="button"
					tabindex="0"
					draggable="true"
					title="Drag to reorder block, or click to open block menu"
					onclick={(e) => {
						e.stopPropagation();
						const rect = e.currentTarget.getBoundingClientRect();
						const edgeGap = 12;
						const spaceAbove = Math.max(0, rect.top - edgeGap);
						const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - edgeGap);
						openUpward = spaceAbove > spaceBelow;
						blockMenuMaxHeight = Math.min(380, openUpward ? spaceAbove : spaceBelow);
						isActionMenuOpen = !isActionMenuOpen;
					}}
					ondragstart={handleDragStart}
					ondragend={handleDragEnd}
					onkeydown={(e) => e.key === ' ' && (isActionMenuOpen = !isActionMenuOpen)}
				>
					<GripVertical size={19} />
				</div>

				<!-- Floating Block Action Options Dropdown -->
				{#if isActionMenuOpen}
					<div class="block-action-menu" class:open-upward={openUpward} class:on-right={gutterOnRight} style={`--block-menu-max-height: ${blockMenuMaxHeight}px`}>
						<input
							bind:this={blockTypeSearchInput}
							class="menu-search-input"
							aria-label="Search block"
							placeholder="Search block"
							value={blockTypeSearchQuery}
							oninput={handleBlockTypeSearchInput}
							onkeydown={handleBlockTypeSearchKeydown}
						/>
						<button class="menu-item-action" hidden={Boolean(blockTypeSearchQuery.trim())} onclick={deleteActiveBlock}>
							<Trash2 size={13} class="menu-icon" />
							<span>Delete block</span>
						</button>
						<button class="menu-item-action" hidden={Boolean(blockTypeSearchQuery.trim())} onclick={duplicateActiveBlock}>
							<Copy size={13} class="menu-icon" />
							<span>Duplicate block</span>
						</button>
						<hr class="menu-divider" hidden={Boolean(blockTypeSearchQuery.trim())} />
						<div class="menu-section-label" hidden={Boolean(blockTypeSearchQuery.trim())}>Turn into</div>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('paragraph')} hidden={!isBlockTypeSearchMatch('paragraph')} onclick={() => convertActiveBlockTo('paragraph')}>
							<Type size={13} class="menu-icon" />
							<span>Text Paragraph</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('heading', 1)} hidden={!isBlockTypeSearchMatch('heading', 1)} onclick={() => convertActiveBlockTo('heading', 1)}>
							<Heading1 size={13} class="menu-icon" />
							<span>Heading 1</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('heading', 2)} hidden={!isBlockTypeSearchMatch('heading', 2)} onclick={() => convertActiveBlockTo('heading', 2)}>
							<Heading2 size={13} class="menu-icon" />
							<span>Heading 2</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('heading', 3)} hidden={!isBlockTypeSearchMatch('heading', 3)} onclick={() => convertActiveBlockTo('heading', 3)}>
							<Heading3 size={13} class="menu-icon" />
							<span>Heading 3</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('toggleHeading', 1)} hidden={!isBlockTypeSearchMatch('toggleHeading', 1)} onclick={() => convertActiveBlockTo('toggleHeading', 1)}>
							<ChevronRight size={13} class="menu-icon" />
							<span>Toggle Heading 1</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('toggleHeading', 2)} hidden={!isBlockTypeSearchMatch('toggleHeading', 2)} onclick={() => convertActiveBlockTo('toggleHeading', 2)}>
							<ChevronRight size={13} class="menu-icon" />
							<span>Toggle Heading 2</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('toggleHeading', 3)} hidden={!isBlockTypeSearchMatch('toggleHeading', 3)} onclick={() => convertActiveBlockTo('toggleHeading', 3)}>
							<ChevronRight size={13} class="menu-icon" />
							<span>Toggle Heading 3</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('image')} hidden={!isBlockTypeSearchMatch('image')} onclick={() => convertActiveBlockTo('image')}>
							<ImageIcon size={13} class="menu-icon" />
							<span>Image</span>
						</button>
		<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('file')} hidden={!isBlockTypeSearchMatch('file')} onclick={() => convertActiveBlockTo('file')}>
			<Paperclip size={13} class="menu-icon" />
			<span>File</span>
		</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('bulletList')} hidden={!isBlockTypeSearchMatch('bulletList')} onclick={() => convertActiveBlockTo('bulletList')}>
							<List size={13} class="menu-icon" />
							<span>Bullet List</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('orderedList')} hidden={!isBlockTypeSearchMatch('orderedList')} onclick={() => convertActiveBlockTo('orderedList')}>
							<ListOrdered size={13} class="menu-icon" />
							<span>Numbered List</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('blockquote')} hidden={!isBlockTypeSearchMatch('blockquote')} onclick={() => convertActiveBlockTo('blockquote')}>
							<Quote size={13} class="menu-icon" />
							<span>Quote Block</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('poetry')} hidden={!isBlockTypeSearchMatch('poetry')} onclick={() => convertActiveBlockTo('poetry')}>
							<Feather size={13} class="menu-icon" />
							<span>Poetry</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('codeBlock')} hidden={!isBlockTypeSearchMatch('codeBlock')} onclick={() => convertActiveBlockTo('codeBlock')}>
							<Code size={13} class="menu-icon" />
							<span>Code Block</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('todoList')} hidden={!isBlockTypeSearchMatch('todoList')} onclick={() => convertActiveBlockTo('todoList')}>
							<CheckSquare size={13} class="menu-icon" />
							<span>To-do List</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('divider')} hidden={!isBlockTypeSearchMatch('divider')} onclick={() => convertActiveBlockTo('divider')}>
							<Minus size={13} class="menu-icon" />
							<span>Divider</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('table')} hidden={!isBlockTypeSearchMatch('table')} onclick={() => convertActiveBlockTo('table')}>
							<TableIcon size={13} class="menu-icon" />
							<span>Table</span>
						</button>
						<button class="menu-item-action" class:search-match={isFirstBlockTypeSearchMatch('database')} hidden={!isBlockTypeSearchMatch('database')} onclick={() => convertActiveBlockTo('database')}>
							<Database size={13} class="menu-icon" />
							<span>Database Table</span>
						</button>
						{#if blockTypeSearchQuery.trim() && getBlockTypeSearchMatches().length === 0}
							<div class="menu-search-empty" role="status">No matching block types</div>
						{/if}
					</div>
				{/if}
			</div>
		{/if}

		<div bind:this={editorElement} class="tiptap-editor-element"></div>

		<!-- Table controls: column/row handles open the insert/delete menus for simple tables. -->
		{#if !isLocked && isTableHovered && activeTableNode}
			<!-- Column Handle (above cell) -->
			<button 
				type="button"
				class="table-col-handle"
				style="top: {columnHandlePosition.top}px; left: {columnHandlePosition.left}px;"
				onclick={handleColumnHandleClick}
				title="Column options"
			></button>

			<!-- Row Handle (left of cell) -->
			<button 
				type="button"
				class="table-row-handle"
				style="top: {rowHandlePosition.top}px; left: {rowHandlePosition.left}px;"
				onclick={handleRowHandleClick}
				title="Row options"
			></button>
		{/if}

		<!-- Column Options Dropdown -->
		{#if !isLocked && isColMenuOpen}
			<div 
				class="table-handle-menu"
				style="top: {colMenuPosition.top}px; left: {colMenuPosition.left}px;"
			>
				<button 
					type="button" 
					class="menu-item-action"
					onclick={() => {
						if (isLocked) return;
						editor?.chain().focus().deleteColumn().run();
						isColMenuOpen = false;
						isTableHovered = false;
					}}
				>
					<Trash2 size={13} class="menu-icon" />
					<span>Delete column</span>
				</button>
				<button 
					type="button" 
					class="menu-item-action"
					onclick={() => {
						if (isLocked) return;
						editor?.chain().focus().addColumnBefore().run();
						isColMenuOpen = false;
					}}
				>
					<Plus size={13} class="menu-icon" />
					<span>Insert left</span>
				</button>
				<button 
					type="button" 
					class="menu-item-action"
					onclick={() => {
						if (isLocked) return;
						editor?.chain().focus().addColumnAfter().run();
						isColMenuOpen = false;
					}}
				>
					<Plus size={13} class="menu-icon" />
					<span>Insert right</span>
				</button>
			</div>
		{/if}

		<!-- Row Options Dropdown -->
		{#if !isLocked && isRowMenuOpen}
			<div 
				class="table-handle-menu"
				style="top: {rowMenuPosition.top}px; left: {rowMenuPosition.left}px;"
			>
				<button 
					type="button" 
					class="menu-item-action"
					onclick={() => {
						if (isLocked) return;
						editor?.chain().focus().deleteRow().run();
						isRowMenuOpen = false;
						isTableHovered = false;
					}}
				>
					<Trash2 size={13} class="menu-icon" />
					<span>Delete row</span>
				</button>
				<button 
					type="button" 
					class="menu-item-action"
					onclick={() => {
						if (isLocked) return;
						editor?.chain().focus().addRowBefore().run();
						isRowMenuOpen = false;
					}}
				>
					<Plus size={13} class="menu-icon" />
					<span>Insert above</span>
				</button>
				<button 
					type="button" 
					class="menu-item-action"
					onclick={() => {
						if (isLocked) return;
						editor?.chain().focus().addRowAfter().run();
						isRowMenuOpen = false;
					}}
				>
					<Plus size={13} class="menu-icon" />
					<span>Insert below</span>
				</button>
			</div>
		{/if}

		<div bind:this={bubbleMenuElement} class="editor-bubble-menu" class:locked={isLocked}>
			{#if editor}
				<button
					type="button"
					class="bubble-btn"
					class:active={isFormattingActive('bold')}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => editor!.chain().focus().toggleBold().run()}
					title="Bold"
				>
					<Bold size={14} />
				</button>
				<button
					type="button"
					class="bubble-btn"
					class:active={isFormattingActive('italic')}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => editor!.chain().focus().toggleItalic().run()}
					title="Italic"
				>
					<Italic size={14} />
				</button>
				<button
					type="button"
					class="bubble-btn"
					class:active={isFormattingActive('strike')}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => editor!.chain().focus().toggleStrike().run()}
					title="Strikethrough"
				>
					<span style="text-decoration: line-through; font-weight: bold; font-size: 11px; line-height: 1;">S</span>
				</button>
				<!-- Color & Highlight Picker -->
				{#if !isLocked}
					<div style="position: relative; display: inline-block;">
						<button
							type="button"
							class="bubble-btn bubble-color-btn"
							onmousedown={(e) => e.preventDefault()}
							onclick={() => isColorMenuOpen = !isColorMenuOpen}
							title="Text Color & Highlights"
						>
							<Palette size={14} />
						</button>

						{#if isColorMenuOpen}
							<!-- svelte-ignore a11y_no_static_element_interactions -->
							<div class="color-picker-dropdown" onmousedown={(e) => e.preventDefault()}>
								<div class="color-dropdown-section">Text Color</div>
								{#each colors as color}
									<button
										type="button"
										class="color-dropdown-item"
										onmousedown={(e) => e.preventDefault()}
										onclick={() => {
											if (color.value === 'var(--text-main)') {
												safeUnsetColor(editor);
											} else {
												editor!.chain().focus().setColor(color.value).run();
											}
										}}
									>
										<span class="color-swatch" style="color: {color.value};">A</span>
										<span>{color.name}</span>
									</button>
								{/each}

								<div class="color-dropdown-section">Highlight</div>
								{#each highlights as hl}
									<button
										type="button"
										class="color-dropdown-item"
										onmousedown={(e) => e.preventDefault()}
										onclick={() => {
											if (hl.value === 'transparent') {
												editor!.chain().focus().unsetHighlight().run();
											} else {
												editor!.chain().focus().setHighlight({ color: hl.value }).run();
											}
										}}
									>
										<span class="color-swatch-highlight" style="background-color: {hl.value === 'transparent' ? 'transparent' : hl.value}; border: {hl.value === 'transparent' ? '1px dashed var(--text-muted)' : 'none'};">A</span>
										<span>{hl.name}</span>
									</button>
								{/each}
							</div>
						{/if}
					</div>
				{/if}
				<div class="bubble-divider"></div>
				<button
					type="button"
					class="bubble-btn"
					class:active={isFormattingActive('code')}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => editor!.chain().focus().toggleCode().run()}
					title="Inline Code"
				>
					<Code size={14} />
				</button>
				<button
					type="button"
					class="bubble-btn"
					class:active={isFormattingActive('link')}
					onmousedown={(e) => e.preventDefault()}
					onclick={setLink}
					title="Link"
				>
					<LinkIcon size={14} />
				</button>
				<button
					type="button"
					class="bubble-btn"
					onmousedown={(e) => e.preventDefault()}
					onclick={() => openLinkBookmarkPicker()}
					title="Insert link bookmark"
					aria-label="Insert link bookmark"
				>
					<Bookmark size={14} />
				</button>
				<button type="button" class="bubble-btn" title="Turn selected paragraphs into a quote" aria-label="Turn selected paragraphs into a quote"
					onmousedown={(e) => e.preventDefault()}
					onclick={() => { if (editor) convertSelectedParagraphs(editor, 'blockquote', editor.state.selection); }}>
					<Quote size={14} />
				</button>
				<button type="button" class="bubble-btn" title="Turn selected paragraphs into poetry" aria-label="Turn selected paragraphs into poetry"
					onmousedown={(e) => e.preventDefault()}
					onclick={() => { if (editor) convertSelectedParagraphs(editor, 'poetry', editor.state.selection); }}>
					<Feather size={14} />
				</button>


			{/if}
		</div>

		<!-- Floating Slash Command suggestions menu -->
		{#if isSlashMenuOpen && filteredItems.length > 0}
			<div 
				bind:this={slashMenuElement}
				class="slash-command-menu"
				class:opens-above={slashMenuOpensAbove}
				style={`top: ${slashMenuPosition.top}px; left: ${slashMenuPosition.left}px; --slash-menu-max-height: ${slashMenuMaxHeight}px`}
			>
				{#each filteredItems as item, index}
					<button 
						type="button"
						class="slash-menu-item" 
						class:selected={index === slashSelectedIndex}
						onclick={() => handleSlashItemClick(item)}
					>
						<div class="slash-icon-wrapper">
							<item.icon size={16} />
						</div>
						<div class="slash-text-wrapper">
							<div class="slash-title">{item.title}</div>
							<div class="slash-desc">{item.description}</div>
						</div>
					</button>
				{/each}
			</div>
		{/if}
	</div>

	<input
		bind:this={imageFileInput}
		type="file"
		accept="image/png,image/jpeg,image/gif,image/webp"
		class="image-file-input"
		onchange={handleImageFileInput}
	/>
	<input
		bind:this={attachmentFileInput}
		type="file"
		accept="*/*"
		class="image-file-input"
		onchange={handleAttachmentFileInput}
	/>
	{#if attachmentError}
		<p class="attachment-upload-error" role="alert">{attachmentError}</p>
	{:else if isAttachmentUploading}
		<p class="attachment-upload-error" role="status">Uploading file…</p>
	{/if}

	{#if isImagePickerOpen}
		<div class="image-picker-backdrop" role="presentation" onclick={closeImagePicker}></div>
		<div class="image-picker" role="dialog" aria-modal="true" aria-label="Add image">
			<div class="image-picker-header">
				<div>
					<h2>Add an image</h2>
					<p>Upload a file or embed an HTTPS image link.</p>
				</div>
				<button type="button" class="image-picker-close" onclick={closeImagePicker} aria-label="Close image picker">×</button>
			</div>

			<button type="button" class="image-upload-button" disabled={isImageUploading || isAttachmentUploading} onclick={selectLocalImage}>
				<ImageIcon size={18} />
				<span>{isImageUploading ? 'Uploading image…' : 'Upload image'}</span>
			</button>

			<div class="image-picker-separator"><span>or</span></div>
			<label class="image-url-label" for="image-url">Embed link</label>
			<div class="image-url-row">
				<input id="image-url" bind:value={imageUrl} placeholder="https://example.com/image.png" onkeydown={(event) => event.key === 'Enter' && insertRemoteImage()} />
				<button type="button" disabled={!imageUrl.trim()} onclick={insertRemoteImage}>Embed</button>
			</div>
			{#if imageError}
				<p class="image-picker-error">{imageError}</p>
			{/if}
		</div>
	{/if}

	{#if isLinkBookmarkPickerOpen}
		<div class="image-picker-backdrop" role="presentation" onclick={closeLinkBookmarkPicker}></div>
		<div
			class="image-picker link-bookmark-picker"
			role="dialog"
			aria-modal="true"
			aria-labelledby="link-bookmark-heading"
		>
			<form onsubmit={(event) => { event.preventDefault(); insertLinkBookmark(); }}>
				<div class="image-picker-header">
					<h2 id="link-bookmark-heading">{linkBookmarkEditPos !== null ? 'Edit link bookmark' : 'Add a link bookmark'}</h2>
					<button type="button" class="image-picker-close" onclick={closeLinkBookmarkPicker} aria-label="Close link bookmark form">×</button>
				</div>
				<label class="image-url-label" for="bookmark-title">Title</label>
				<input
					id="bookmark-title"
					class="link-bookmark-field"
					maxlength="160"
					placeholder="Link title"
					bind:value={linkBookmarkTitle}
					oninput={() => linkBookmarkTitleEdited = true}
				/>
				<label class="image-url-label link-bookmark-title-label" for="bookmark-url">URL</label>
				<input
					id="bookmark-url"
					class="link-bookmark-field"
					type="url"
					inputmode="url"
					autocomplete="url"
					placeholder="https://example.com/article"
					value={linkBookmarkUrl}
					oninput={(event) => updateLinkBookmarkUrl(event.currentTarget.value)}
					required
				/>
				{#if linkBookmarkError}
					<p class="image-picker-error" role="alert">{linkBookmarkError}</p>
				{/if}
				<div class="link-bookmark-actions">
					<button type="button" onclick={closeLinkBookmarkPicker}>Cancel</button>
					<button type="submit">{linkBookmarkEditPos !== null ? 'Save changes' : 'Add bookmark'}</button>
				</div>
			</form>
		</div>
	{/if}

	{#if imageViewer}
		<div class="image-viewer" role="dialog" aria-modal="true" aria-label="Image preview" tabindex="-1">
			<button type="button" class="image-viewer-close" onclick={() => closeImageViewer()} aria-label="Close image preview" title="Close">
				<X size={24} />
			</button>
				<div class="image-viewer-controls" role="group" aria-label="Image zoom controls">
					<button type="button" class="image-viewer-control" onclick={zoomImageViewerOut} disabled={imageViewerZoom <= IMAGE_VIEWER_MIN_ZOOM} aria-label="Zoom out" title="Zoom out">
						<Minus size={22} />
					</button>
					<button type="button" class="image-viewer-zoom" onclick={resetImageViewer} aria-label="Reset zoom" title="Reset zoom">{Math.round(imageViewerZoom * 100)}%</button>
					<button type="button" class="image-viewer-control" onclick={zoomImageViewerIn} disabled={imageViewerZoom >= IMAGE_VIEWER_MAX_ZOOM} aria-label="Zoom in" title="Zoom in">
						<Plus size={22} />
					</button>
				</div>

			<button
				type="button"
				class="image-viewer-stage"
				class:panning={isImageViewerPanning}
				onclick={handleImageViewerStageClick}
				onpointerdown={handleImageViewerPointerDown}
				onpointermove={handleImageViewerPointerMove}
				onpointerup={handleImageViewerPointerUp}
				onpointercancel={handleImageViewerPointerUp}
				onwheel={handleImageViewerWheel}
				aria-label="Close image preview"
			>
				<img
					class="image-viewer-image"
					src={imageViewer.src}
					alt={imageViewer.alt}
					draggable="false"
					style={`transform: translate(${imageViewerPan.x}px, ${imageViewerPan.y}px) scale(${imageViewerZoom});`}
				/>
			</button>

			{#if imageViewer.title}
				<p class="image-viewer-caption">{imageViewer.title}</p>
			{/if}
		</div>
	{/if}
	{#if imageCopyError}
		<p class="image-copy-error" role="status">Couldn’t copy the image. Try the browser’s Copy image menu.</p>
	{/if}
</article>

<style>
	:global(.ProseMirror .search-result-highlight) {
		background-color: #ffd866;
		color: #211b00;
		border-radius: 2px;
	}
	:global(.android-formatting-selection) {
		background: color-mix(in srgb, var(--accent-color) 22%, transparent);
	}
	.editor-page {
		position: relative;
		padding-top: 24px;
	}

	.file-drop-overlay {
		position: fixed;
		inset: 0;
		z-index: 3000;
		pointer-events: none;
		display: grid;
		place-items: center;
		padding: 24px;
		background: color-mix(in srgb, var(--accent-color, #5b8def) 10%, transparent);
	}

	.file-drop-highlight {
		width: min(100%, 560px);
		min-height: 220px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		border: 2px dashed var(--accent-color, #5b8def);
		border-radius: 18px;
		background: var(--bg-sidebar);
		color: var(--text-main);
		text-align: center;
		box-shadow: 0 12px 40px rgba(0, 0, 0, 0.18);
	}

	.file-drop-highlight strong {
		font-size: 18px;
	}

	.file-drop-highlight span {
		color: var(--text-muted);
		font-size: 14px;
	}

	@media (max-width: 768px) {
		.editor-page {
			padding-top: 8px;
		}
	}

	/* Floating Gutter handles */
	.block-gutter {
		position: absolute;
		display: flex;
		align-items: center;
		gap: 2px;
		height: 24px;
		z-index: 100;
		user-select: none;
	}

	.gutter-btn {
		width: 20px;
		height: 24px;
		border-radius: 4px;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--text-muted);
		cursor: pointer;
		transition: background var(--transition-speed), color var(--transition-speed);
	}

	.gutter-btn:hover {
		background-color: var(--hover-sidebar);
		color: var(--text-main);
	}

	.drag-btn {
		cursor: grab;
	}

	.drag-btn:active {
		cursor: grabbing;
	}

	/* Floating Options Menu */
	.block-action-menu {
		position: absolute;
		top: 24px;
		left: 20px;
		background-color: var(--bg-canvas);
		border: 1px solid var(--border-color);
		border-radius: 6px;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.1);
		padding: 6px 4px;
		width: 170px;
		max-height: min(380px, var(--block-menu-max-height, calc(100vh - 24px)));
		overflow-y: auto;
		scrollbar-width: none;
		-ms-overflow-style: none;
		display: flex;
		flex-direction: column;
		gap: 2px;
		z-index: 200;
	}

	.block-action-menu::-webkit-scrollbar {
		display: none;
	}

	.block-action-menu.on-right {
		left: auto;
		right: 20px;
	}

	.block-action-menu.open-upward {
		top: auto;
		bottom: 24px;
	}

	.menu-search-input {
		box-sizing: border-box;
		width: calc(100% - 8px);
		height: 26px;
		margin: 2px 4px 4px;
		padding: 3px 7px;
		border: 1px solid var(--border-color);
		border-radius: 4px;
		background: var(--bg-canvas);
		color: var(--text-main);
		font: inherit;
		font-size: 12px;
		line-height: 18px;
	}

	.menu-search-input:focus {
		border-color: var(--accent-color);
		outline: 1px solid var(--accent-color);
	}

	.menu-search-empty {
		padding: 8px;
		color: var(--text-muted);
		font-size: 12px;
	}

	:root.dark .block-action-menu {
		box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
	}

	.menu-item-action {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 8px;
		width: 100%;
		border-radius: 4px;
		font-size: 13px;
		color: var(--text-main);
		text-align: left;
		cursor: pointer;
		transition: background var(--transition-speed);
	}

	.menu-item-action[hidden] {
		display: none;
	}

	.menu-item-action.search-match {
		background-color: var(--hover-sidebar);
		outline: 1px solid var(--accent-color);
	}

	.menu-item-action:hover {
		background-color: var(--hover-sidebar);
	}

	.menu-item-action :global(svg) {
		color: var(--text-muted);
	}

	.menu-divider {
		border: none;
		border-top: 1px solid var(--border-color);
		margin: 4px 0;
	}

	.menu-section-label {
		font-size: 10px;
		font-weight: 600;
		color: var(--text-muted);
		text-transform: uppercase;
		letter-spacing: 0.5px;
		padding: 2px 8px 4px;
	}

	/* Combined save status and page lock controls */
	.page-status-controls {
		position: fixed;
		top: calc(10px + env(safe-area-inset-top));
		right: max(20px, env(safe-area-inset-right));
		display: inline-flex;
		align-items: center;
		gap: 4px;
		z-index: 1000;
	}

	.autosave-indicator,
	.page-lock-btn,
	.page-undo-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 34px;
		height: 34px;
		font-size: 12px;
		padding: 0;
		border-radius: 4px;
		background-color: var(--bg-sidebar);
		border: 1px solid var(--border-color);
		user-select: none;
		transition: color var(--transition-speed), border-color var(--transition-speed);
	}

	.autosave-indicator {
		color: var(--text-muted);
		pointer-events: none;
	}

	.page-lock-controls {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}

	.page-lock-btn {
		color: var(--text-muted);
		cursor: pointer;
		border: none;
		background: transparent;
	}

	.page-undo-btn {
		color: var(--text-muted);
		cursor: pointer;
		border: none;
		background: transparent;
	}

	.page-undo-btn:hover:not(:disabled) {
		color: var(--text-main);
		background: transparent;
	}

	.page-undo-btn:disabled {
		cursor: default;
		opacity: 0.4;
	}

	.page-lock-btn:hover {
		color: var(--text-main);
		background: transparent;
	}

	.page-lock-btn:disabled {
		cursor: wait;
		opacity: 0.55;
	}

	@media (min-width: 768px) {
		.page-lock-controls {
			border: 0;
			border-radius: 999px;
			background-color: var(--bg-sidebar);
			color: var(--text-main);
			box-shadow: inset 0 0 0 1px var(--border-color), 0 2px 8px rgb(0 0 0 / 12%);
		}

		.page-lock-btn {
			width: 44px;
			height: 40px;
			border-radius: 999px;
			color: var(--text-main);
		}

		.page-lock-btn :global(svg) {
			width: 22px;
			height: 22px;
		}
	}

	.autosave-indicator.status-saving {
		color: color-mix(in srgb, #829bb0 75%, var(--text-muted));
		border-color: transparent;
		background: transparent;
	}

	.autosave-indicator.status-error {
		color: var(--error-color);
		border-color: var(--error-color);
	}

	.save-conflict {
		position: fixed;
		top: calc(54px + env(safe-area-inset-top));
		right: max(20px, env(safe-area-inset-right));
		z-index: 1001;
		max-width: min(420px, calc(100vw - 32px));
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 12px;
		border: 1px solid var(--error-color);
		border-radius: 8px;
		background: var(--bg-primary);
		color: var(--text-primary);
		box-shadow: 0 6px 24px rgb(0 0 0 / 12%);
		font-size: 12px;
	}

	.save-conflict button {
		flex: 0 0 auto;
		border: 0;
		border-radius: 6px;
		padding: 7px 9px;
		background: var(--accent-color);
		color: white;
		font: inherit;
		cursor: pointer;
	}

	:global(.mobile) .page-status-controls {
		top: calc(var(--mobile-controls-top) + env(safe-area-inset-top));
		right: max(24px, env(safe-area-inset-right));
		gap: 6px;
	}

	@media (max-width: 767px) {
		:global(.app-container:not(.mobile)) .page-status-controls {
			top: calc(var(--mobile-controls-top) + env(safe-area-inset-top));
			right: max(24px, env(safe-area-inset-right));
			gap: 6px;
		}

		:global(.app-container:not(.mobile)) .autosave-indicator,
		:global(.app-container:not(.mobile)) .page-lock-btn,
		:global(.app-container:not(.mobile)) .page-undo-btn {
			width: 52px;
			height: 44px;
			border-radius: 999px;
		}

		:global(.app-container:not(.mobile)) .page-lock-controls {
			gap: 0;
		}

		:global(.app-container:not(.mobile)) .page-lock-btn,
		:global(.app-container:not(.mobile)) .page-undo-btn {
			color: var(--text-main);
		}
	}

	:global(.mobile) .autosave-indicator,
	:global(.mobile) .page-lock-btn,
	:global(.mobile) .page-undo-btn {
		width: 52px;
		height: 44px;
		border-radius: 999px;
	}

	:global(.mobile) .page-lock-controls {
		gap: 0;
	}

	:global(.mobile) .page-lock-btn,
	:global(.mobile) .page-undo-btn {
		color: var(--text-main);
	}

	:global(.mobile) .page-lock-btn:hover:not(:disabled),
	:global(.mobile) .page-undo-btn:hover:not(:disabled) {
		background-color: var(--hover-icon);
	}

	:global(.app-container) .page-lock-btn.locked {
		color: color-mix(in srgb, var(--text-main) 72%, var(--bg-sidebar));
	}

	.page-header-row {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 24px;
	}

	.page-icon-wrapper {
		margin-bottom: 0;
		user-select: none;
		display: inline-block;
		position: relative;
		flex-shrink: 0;
	}

	.page-icon-wrapper.locked {
		pointer-events: none;
	}

	.icon-btn-picker {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 38px;
		height: 38px;
		border-radius: 6px;
		background: transparent;
		cursor: pointer;
		transition: background var(--transition-speed);
		padding: 0;
	}

	.icon-btn-picker:hover {
		background-color: var(--hover-icon);
	}

	:global(.main-page-icon) {
		font-size: 28px;
		color: var(--text-main);
	}

	.icon-picker-overlay {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 100;
	}

	.icon-picker-popover {
		position: absolute;
		top: 100%;
		left: 0;
		margin-top: 8px;
		width: 280px;
		background-color: var(--bg-sidebar);
		border: 1px solid var(--border-color);
		border-radius: 8px;
		box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
		z-index: 110;
		padding: 8px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.icon-picker-search {
		display: flex;
		gap: 6px;
	}

	.icon-picker-search input {
		flex: 1;
		background-color: var(--bg-canvas);
		border: 1px solid var(--border-color);
		border-radius: 4px;
		padding: 4px 8px;
		font-size: 13px;
		color: var(--text-main);
	}

	.apply-emoji-btn {
		background-color: var(--accent-color);
		color: white;
		border-radius: 4px;
		padding: 4px 8px;
		font-size: 12px;
		font-weight: 500;
	}

	.icon-picker-grid {
		display: grid;
		grid-template-columns: repeat(6, 1fr);
		gap: 4px;
		max-height: 180px;
		overflow-y: auto;
		padding-right: 4px;
	}

	.icon-color-section {
		border-top: 1px solid var(--border-color);
		padding-top: 8px;
	}

	.icon-color-label {
		display: block;
		margin-bottom: 6px;
		font-size: 11px;
		font-weight: 600;
		color: var(--text-muted);
	}

	.icon-color-palette {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
	}

	.icon-color-item {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border: 1px solid transparent;
		border-radius: 50%;
		transition: transform var(--transition-speed), border-color var(--transition-speed);
	}

	.icon-color-item:hover,
	.icon-color-item.active {
		border-color: var(--text-main);
		transform: scale(1.1);
	}

	.icon-color-swatch {
		width: 13px;
		height: 13px;
		border-radius: 50%;
		box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.14);
	}

	.icon-picker-item {
		display: flex;
		align-items: center;
		justify-content: center;
		aspect-ratio: 1;
		border-radius: 4px;
		color: var(--text-muted);
		transition: background var(--transition-speed), color var(--transition-speed);
	}

	.icon-picker-item:hover {
		background-color: var(--hover-icon);
		color: var(--text-main);
	}

	.icon-picker-item.active {
		background-color: var(--active-sidebar);
		color: var(--accent-color);
	}

	/* Subpages nested list styling */
	.subpages-list {
		zoom: var(--editor-font-scale, 1);
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin-top: 12px;
		margin-bottom: 20px;
		padding: 4px 0;
	}

	.subpages-item {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		font-size: 18px;
		color: var(--text-main);
		text-decoration: none;
		padding: 7px 10px;
		border-radius: 4px;
		width: max-content;
		max-width: 100%;
		transition: background-color var(--transition-speed);
	}

	.subpages-item:hover {
		background-color: var(--hover-sidebar);
	}

	.subpages-item-text {
		font-weight: 550;
		line-height: 1.25;
		transition: color var(--transition-speed);
	}

	.subpages-item:hover .subpages-item-text {
		color: var(--text-main);
	}

	.subpages-icon-wrapper {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: var(--text-main);
		transition: transform var(--transition-speed);
	}

	.subpages-item:hover .subpages-icon-wrapper {
		transform: scale(1.05);
	}

	.title-row {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 0;
		flex: 1;
		min-width: 0;
	}

	.title-form {
		flex: 1;
		min-width: 0;
	}

	.toggle-page-actions {
		display: flex;
		align-items: center;
		gap: 2px;
		flex-shrink: 0;
	}

	.toggle-page-action {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border-radius: 5px;
		color: var(--text-muted);
	}

	.toggle-page-action:hover:not(:disabled) {
		background: var(--hover-sidebar);
		color: var(--text-main);
	}

	.page-title-input {
		width: 100%;
		font-size: 32px;
		font-weight: 700;
		color: var(--text-main);
		border: none;
		background: transparent;
		outline: none;
		line-height: 1.3;
		padding: 2px 0 4px;
	}

	.page-title-input.arabic-text-input,
	.subpages-item-text.arabic-text-input {
		direction: rtl;
		text-align: right;
	}

	/* Editor Canvas Styling */
	.editor-canvas-container {
		width: 100%;
		margin-top: 16px;
		position: relative;
	}

	.tiptap-editor-element {
		width: 100%;
		outline: none;
	}

	:global(.tiptap-content-canvas img.editor-image) {
		display: block;
		max-width: 100%;
		height: auto;
		border-radius: 6px;
		margin: 10px 0;
		cursor: pointer;
	}

	:global(.tiptap-content-canvas .editor-file-attachment) {
		display: flex;
		align-items: center;
		gap: 12px;
		width: min(100%, 560px);
		margin: 10px 0;
		padding: 12px 14px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: var(--bg-sidebar);
	}

	:global(.tiptap-content-canvas .editor-file-attachment-open) {
		display: flex;
		align-items: center;
		flex: 1;
		min-width: 0;
		gap: 12px;
		color: var(--text-main);
		text-decoration: none;
	}

	:global(.tiptap-content-canvas .editor-file-attachment-download) {
		flex: 0 0 auto;
		padding: 6px 9px;
		border-radius: 6px;
		color: var(--accent-color);
		font-size: 13px;
		text-decoration: none;
	}

	:global(.tiptap-content-canvas .editor-file-attachment-download:hover) {
		border-color: var(--accent-color);
		background: var(--bg-canvas);
	}

	:global(.editor-file-attachment-icon) {
		display: grid;
		place-items: center;
		flex: 0 0 36px;
		height: 36px;
		border-radius: 7px;
		background: var(--bg-canvas);
		color: var(--accent-color);
		border: 1px solid currentColor;
		font-size: 9px;
		font-weight: 700;
		letter-spacing: 0.02em;
		line-height: 1;
		text-transform: uppercase;
	}

	:global(.editor-file-attachment-icon[data-file-type='pdf']) { color: #c13d44; }
	:global(.editor-file-attachment-icon[data-file-type='archive']) { color: #8054b8; }
	:global(.editor-file-attachment-icon[data-file-type='document']) { color: #3975c6; }
	:global(.editor-file-attachment-icon[data-file-type='spreadsheet']) { color: #28815b; }
	:global(.editor-file-attachment-icon[data-file-type='presentation']) { color: #c66b32; }
	:global(.editor-file-attachment-icon[data-file-type='code']) { color: #9a7417; }
	:global(.editor-file-attachment-icon[data-file-type='image']) { color: #8154af; }
	:global(.editor-file-attachment-icon[data-file-type='audio']) { color: #a24987; }
	:global(.editor-file-attachment-icon[data-file-type='video']) { color: #bc4d55; }
	:global(.editor-file-attachment-icon[data-file-type='file']) { color: var(--accent-color); }

	:global(.editor-file-attachment-details) {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 3px;
	}

	:global(.editor-file-attachment-name) {
		overflow: hidden;
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	:global(.editor-file-attachment-metadata) {
		color: var(--text-muted);
		font-size: 12px;
	}

	.attachment-upload-error {
		position: fixed;
		bottom: 16px;
		left: 50%;
		z-index: 800;
		max-width: calc(100vw - 32px);
		transform: translateX(-50%);
		padding: 9px 13px;
		border-radius: 7px;
		background: var(--bg-sidebar);
		color: var(--text-main);
		box-shadow: 0 3px 16px rgba(0, 0, 0, 0.2);
	}

	:global(.tiptap-content-canvas:not([contenteditable='false']) img.editor-image.ProseMirror-selectednode) {
		outline: 2px solid var(--accent-color);
		outline-offset: 2px;
	}

	:global(.tiptap-content-canvas[contenteditable='false'] img.editor-image.ProseMirror-selectednode),
	:global(.tiptap-content-canvas[contenteditable='false'] .ProseMirror-selectednode) {
		outline: none !important;
	}

	:global([data-resize-container][data-node='image']) {
		margin: 10px 0;
		max-width: 100%;
	}

	:global([data-resize-container][data-node='image'] img.editor-image) {
		margin: 0;
	}

	:global([data-resize-container][data-node='image'] [data-resize-handle]) {
		width: 12px;
		height: 12px;
		margin: -6px;
		border: 2px solid var(--bg-canvas);
		border-radius: 50%;
		background: var(--accent-color);
		z-index: 2;
		opacity: 0;
		pointer-events: none;
		transition: opacity 120ms ease;
	}

	:global(.tiptap-content-canvas[contenteditable='false'] [data-resize-handle]) {
		display: none !important;
		opacity: 0 !important;
		pointer-events: none !important;
	}

	:global(.tiptap-content-canvas:not([contenteditable='false']) [data-resize-container][data-node='image'].ProseMirror-selectednode [data-resize-handle]),
	:global(.tiptap-content-canvas:not([contenteditable='false']) [data-resize-container][data-node='image'][data-resize-state='true'] [data-resize-handle]) {
		opacity: 1;
		pointer-events: auto;
	}

	:global([data-resize-handle='top-left']),
	:global([data-resize-handle='bottom-right']) {
		cursor: nwse-resize;
	}

	:global([data-resize-handle='top-right']),
	:global([data-resize-handle='bottom-left']) {
		cursor: nesw-resize;
	}

	:global(body.image-viewer-open) {
		overflow: hidden;
	}

	.image-viewer {
		position: fixed;
		inset: 0;
		z-index: 1000;
		display: flex;
		flex-direction: column;
		align-items: center;
		background: rgba(15, 15, 18, 0.9);
		backdrop-filter: blur(3px);
		color: white;
	}

	.image-copy-error {
		position: fixed;
		top: calc(76px + env(safe-area-inset-top));
		right: max(24px, env(safe-area-inset-right));
		left: max(24px, env(safe-area-inset-left));
		width: fit-content;
		margin-left: auto;
		z-index: 1002;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: var(--bg-sidebar);
		color: var(--text-main);
		padding: 8px 12px;
		font-size: 14px;
	}

	.image-viewer-close {
		position: absolute;
		top: calc(16px + env(safe-area-inset-top));
		right: max(16px, env(safe-area-inset-right));
		z-index: 2;
	}

	.image-viewer-controls {
		position: absolute;
		bottom: calc(12px + env(safe-area-inset-bottom));
		left: 50%;
		transform: translateX(-50%);
		z-index: 2;
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.image-viewer-control,
	.image-viewer-close,
	.image-viewer-zoom {
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border: 0;
		border-radius: 6px;
		padding: 7px;
		background: transparent;
		color: white;
		filter: drop-shadow(0 1px 4px rgba(0, 0, 0, 0.9));
	}

	.image-viewer-control:hover:not(:disabled),
	.image-viewer-close:hover,
	.image-viewer-zoom:hover {
		background: rgba(255, 255, 255, 0.12);
	}

	.image-viewer-control:disabled {
		cursor: not-allowed;
		opacity: 0.35;
	}

	.image-viewer-zoom {
		width: 58px;
		padding: 0 4px;
		font-size: 13px;
		font-variant-numeric: tabular-nums;
		text-align: center;
		color: rgba(255, 255, 255, 0.8);
	}

	.image-viewer-stage {
		width: 100%;
		min-height: 0;
		flex: 1;
		display: grid;
		place-items: center;
		padding: calc(70px + env(safe-area-inset-top)) 28px calc(100px + env(safe-area-inset-bottom));
		border: 0;
		outline: 0;
		background: transparent;
		overflow: hidden;
		cursor: zoom-out;
		touch-action: none;
	}

	.image-viewer-stage:focus-visible {
		box-shadow: inset 0 0 0 2px var(--accent-color);
	}

	.image-viewer-image {
		display: block;
		max-width: min(92vw, 1400px);
		max-height: calc(100vh - 180px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
		width: auto;
		height: auto;
		object-fit: contain;
		border-radius: 4px;
		box-shadow: 0 18px 70px rgba(0, 0, 0, 0.42);
		user-select: none;
		-webkit-user-drag: none;
		cursor: grab;
		transform-origin: center;
		transition: transform 160ms ease;
	}

	.image-viewer-stage.panning,
	.image-viewer-stage.panning .image-viewer-image {
		cursor: grabbing;
	}

	.image-viewer-stage.panning .image-viewer-image {
		transition: none;
	}

	.image-viewer-caption {
		position: absolute;
		bottom: calc(70px + env(safe-area-inset-bottom));
		max-width: min(80vw, 700px);
		margin: 0;
		font-size: 12px;
		text-align: center;
		color: rgba(255, 255, 255, 0.75);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.image-file-input {
		display: none;
	}

	.image-picker-backdrop {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.28);
		z-index: 500;
	}

	.image-picker {
		position: fixed;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		width: min(420px, calc(100vw - 32px));
		background: var(--bg-sidebar);
		border: 1px solid var(--border-color);
		border-radius: 10px;
		box-shadow: 0 16px 48px rgba(0, 0, 0, 0.3);
		padding: 18px;
		z-index: 501;
	}

	.image-picker-header {
		display: flex;
		justify-content: space-between;
		gap: 16px;
		margin-bottom: 18px;
	}

	.image-picker-header h2 {
		font-size: 16px;
		margin: 0 0 4px;
	}

	.image-picker-header p {
		font-size: 13px;
		color: var(--text-muted);
		margin: 0;
	}

	.image-picker-close {
		font-size: 24px;
		line-height: 1;
		color: var(--text-muted);
		padding: 0 4px;
	}

	.image-upload-button {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 11px;
		border-radius: 6px;
		background: var(--accent-color);
		color: white;
		font-weight: 600;
	}

	.image-upload-button:disabled,
	.image-url-row button:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.image-picker-separator {
		display: flex;
		align-items: center;
		gap: 10px;
		margin: 16px 0;
		color: var(--text-muted);
		font-size: 12px;
	}

	.image-picker-separator::before,
	.image-picker-separator::after {
		content: '';
		flex: 1;
		border-top: 1px solid var(--border-color);
	}

	.image-url-label {
		display: block;
		font-size: 12px;
		font-weight: 600;
		margin-bottom: 6px;
	}

	.image-url-row {
		display: flex;
		gap: 8px;
	}

	.image-url-row input {
		min-width: 0;
		flex: 1;
		border: 1px solid var(--border-color);
		background: var(--bg-canvas);
		color: var(--text-main);
		border-radius: 5px;
		padding: 8px 9px;
	}

	.image-url-row button {
		padding: 8px 12px;
		border-radius: 5px;
		background: var(--active-sidebar);
		color: var(--text-main);
		font-weight: 600;
	}

	.image-picker-error {
		margin: 10px 0 0;
		font-size: 12px;
		color: var(--error-color);
	}

	.link-bookmark-field {
		width: 100%;
		min-width: 0;
		border: 1px solid var(--border-color);
		background: var(--bg-canvas);
		color: var(--text-main);
		border-radius: 5px;
		padding: 9px;
		font: inherit;
		font-size: 14px;
	}

	.link-bookmark-title-label {
		margin-top: 14px;
	}

	.link-bookmark-actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 18px;
	}

	.link-bookmark-actions button {
		min-height: 36px;
		padding: 0 12px;
		border: 1px solid var(--border-color);
		border-radius: 6px;
		background: var(--active-sidebar);
		color: var(--text-main);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
	}

	.link-bookmark-actions button[type='submit'] {
		border-color: var(--accent-color);
		background: var(--accent-color);
		color: #fff;
	}

	/* Blue drop target line indicator (Notion-style) — horizontal */
	.drop-line-indicator {
		position: absolute;
		left: 0;
		right: 0;
		height: 3px;
		background-color: var(--accent-color);
		border-radius: 2px;
		z-index: 50;
		pointer-events: none;
		transition: top 0.05s ease;
	}

	/* Blue drop target line indicator — vertical (column creation) */
	.drop-line-indicator-vertical {
		position: absolute;
		width: 3px;
		background-color: var(--accent-color);
		border-radius: 2px;
		z-index: 50;
		pointer-events: none;
		transition: left 0.05s ease, top 0.05s ease;
	}

	/* Bubble Menu styling */
	.editor-bubble-menu {
		display: flex;
		flex-wrap: wrap;
		max-width: calc(100vw - 16px);
		align-items: center;
		background-color: var(--bg-sidebar);
		border: 1px solid var(--border-color);
		border-radius: 8px;
		padding: 4px;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
		gap: 2px;
		z-index: 100;
		/* BubbleMenu moves this element only after there is a text selection. */
		visibility: hidden;
		opacity: 0;
		position: fixed;
		left: 0;
		top: 0;
	}

	.editor-bubble-menu.locked {
		display: none;
	}

	.bubble-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border-radius: 4px;
		color: var(--text-muted);
		transition: background var(--transition-speed), color var(--transition-speed);
	}

	.bubble-btn:hover {
		background-color: var(--hover-sidebar);
		color: var(--text-main);
	}


	.bubble-btn.active {
		background-color: var(--active-sidebar);
		color: var(--accent-color);
	}

	.bubble-divider {
		width: 1px;
		height: 18px;
		background-color: var(--border-color);
		margin: 0 4px;
	}

	/* Color Picker Dropdown */
	.color-picker-dropdown {
		position: absolute;
		top: 100%;
		right: 0;
		margin-top: 6px;
		background-color: var(--bg-sidebar);
		border: 1px solid var(--border-color);
		border-radius: 8px;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
		z-index: 110;
		width: 180px;
		max-height: 280px;
		overflow-y: auto;
		padding: 6px 0;
	}

	.color-dropdown-section {
		font-size: 10px;
		text-transform: uppercase;
		letter-spacing: 0.5px;
		color: var(--text-muted);
		padding: 6px 12px 2px;
		font-weight: 600;
	}

	.color-dropdown-item {
		display: flex;
		align-items: center;
		width: 100%;
		padding: 5px 12px;
		font-size: 13px;
		color: var(--text-main);
		text-align: left;
		gap: 10px;
		transition: background var(--transition-speed);
	}

	.color-dropdown-item:hover {
		background-color: var(--hover-sidebar);
	}

	.color-swatch {
		font-weight: 700;
		font-size: 14px;
		width: 16px;
		text-align: center;
	}

	.color-swatch-highlight {
		display: inline-block;
		width: 16px;
		height: 16px;
		border-radius: 3px;
		font-size: 11px;
		line-height: 16px;
		font-weight: 700;
		text-align: center;
		color: var(--text-main);
	}

	/* Slash Command Menu styling */
	.slash-command-menu {
		position: fixed;
		background-color: var(--bg-canvas);
		border: 1px solid var(--border-color);
		border-radius: 8px;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.16);
		z-index: 120;
		width: min(280px, calc(100vw - 16px));
		max-height: min(320px, var(--slash-menu-max-height, calc(100dvh - 16px)));
		overflow-y: auto;
		scrollbar-width: none;
		-ms-overflow-style: none;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.slash-command-menu::-webkit-scrollbar {
		display: none;
	}

	.slash-command-menu.opens-above {
		transform: translateY(-100%);
	}

	.slash-menu-item {
		display: flex;
		align-items: center;
		width: 100%;
		padding: 6px 8px;
		border-radius: 4px;
		text-align: left;
		gap: 12px;
		transition: background var(--transition-speed);
	}

	.slash-menu-item:hover,
	.slash-menu-item.selected {
		background-color: var(--hover-sidebar);
	}

	.slash-icon-wrapper {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		border-radius: 6px;
		background-color: var(--bg-canvas);
		border: 1px solid var(--border-color);
		color: var(--text-main);
	}

	.slash-text-wrapper {
		display: flex;
		flex-direction: column;
	}

	.slash-title {
		font-size: 13px;
		font-weight: 550;
		color: var(--text-main);
	}

	.slash-desc {
		font-size: 10px;
		color: var(--text-muted);
		margin-top: 1px;
	}

	/* Row and Column selection handles */
	.table-col-handle, .table-row-handle {
		position: absolute;
		background-color: var(--border-color);
		border-radius: 4px;
		cursor: pointer;
		z-index: 100;
		opacity: 0.5;
		transition: opacity var(--transition-speed), background-color var(--transition-speed), transform var(--transition-speed);
		border: 1px solid var(--border-color);
		box-shadow: 0 1px 3px rgba(0,0,0,0.1);
	}

	.table-col-handle {
		width: 24px;
		height: 8px;
	}

	.table-row-handle {
		width: 8px;
		height: 24px;
	}

	.table-col-handle:hover, .table-row-handle:hover {
		opacity: 1;
		background-color: var(--accent-color);
		border-color: var(--accent-color);
		transform: scale(1.1);
	}

	.table-handle-menu {
		position: absolute;
		background-color: var(--bg-canvas);
		border: 1px solid var(--border-color);
		border-radius: 6px;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
		padding: 4px;
		width: 140px;
		display: flex;
		flex-direction: column;
		gap: 2px;
		z-index: 210;
	}

</style>
