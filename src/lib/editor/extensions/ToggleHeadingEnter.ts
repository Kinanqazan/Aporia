import { TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

export function insertParagraphBesideToggleHeading(view: EditorView) {
	const { state } = view;
	const { selection, schema } = state;
	const { $from, $to } = selection;
	if (!view.editable || $from.parent.type !== schema.nodes.detailsSummary || !$from.sameParent($to)) {
		return false;
	}

	const paragraph = schema.nodes.paragraph;
	const atStart = selection.empty && $from.parentOffset === 0 && $from.parent.content.size > 0;
	const container = $from.node(-2);
	const index = atStart ? $from.index(-2) : $from.indexAfter(-2);
	if (!container.canReplaceWith(index, index, paragraph)) return false;

	const position = atStart ? $from.before(-1) : $from.after(-1);
	const tr = state.tr.insert(position, paragraph.create());
	tr.setSelection(TextSelection.create(tr.doc, position + 1));
	view.dispatch(tr.scrollIntoView());
	return true;
}

export function handleToggleHeadingBeforeInput(view: EditorView, event: InputEvent) {
	// Android Chrome can perform Enter as a native edit without running the editor keymap.
	if (event.inputType !== 'insertParagraph' || !event.cancelable || event.isComposing) return false;
	if (!insertParagraphBesideToggleHeading(view)) return false;
	event.preventDefault();
	return true;
}
