import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { EnhancedTaskItem } from './extensions/TaskListExtension.ts';

const schema = new Schema({ nodes: {
	doc: { content: 'block+' }, text: { group: 'inline' },
	paragraph: { group: 'block', content: 'text*' },
	taskList: { group: 'block', content: 'taskItem+' },
	taskItem: { content: 'paragraph block*', attrs: { checked: { default: false } } }
} });
const item = (text: string) => schema.node('taskItem', null, schema.node('paragraph', null, text ? schema.text(text) : undefined));

function setup(from: number, to: number) {
	const doc = schema.node('doc', null, schema.node('taskList', null, ['One', 'Two', 'Three', 'Four'].map(item)));
	let state = EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });
	const editor = {
		get state() { return state; },
		view: { dispatch(tr: typeof state.tr) { state = state.apply(tr); } }
	};
	return { editor, texts: () => Array.from({ length: state.doc.firstChild!.childCount }, (_, i) => state.doc.firstChild!.child(i).textContent) };
}

test('Backspace and Delete remove fully selected checklist rows', () => {
	for (const key of ['Backspace', 'Delete'] as const) {
		const fixture = setup(10, 22); // all of Two and Three
		const shortcuts = EnhancedTaskItem.config.addKeyboardShortcuts!.call({ name: 'taskItem' } as never);
		assert.equal(shortcuts[key]({ editor: fixture.editor } as never), true);
		assert.deepEqual(fixture.texts(), ['One', 'Four']);
	}
});

test('partial selection remains available for ordinary text deletion', () => {
	const fixture = setup(11, 20);
	const shortcuts = EnhancedTaskItem.config.addKeyboardShortcuts!.call({ name: 'taskItem' } as never);
	assert.equal(shortcuts.Backspace({ editor: fixture.editor } as never), false);
	assert.deepEqual(fixture.texts(), ['One', 'Two', 'Three', 'Four']);
});

test('deleting every selected row keeps a valid empty checklist', () => {
	const fixture = setup(30, 3);
	const shortcuts = EnhancedTaskItem.config.addKeyboardShortcuts!.call({ name: 'taskItem' } as never);
	assert.equal(shortcuts.Delete({ editor: fixture.editor } as never), true);
	assert.deepEqual(fixture.texts(), ['']);
});
