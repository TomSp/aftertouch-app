const ReactNativeEnvironment = require('jest-expo/src/preset/nativeEnvironment');

const {loadYoga, Align, Direction, Edge, FlexDirection, Gutter, Justify, MeasureMode, PositionType, Wrap} = require('yoga-layout/load');
let yoga;

const lengths = [
    'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight',
    'flex', 'flexBasis', 'flexGrow', 'flexShrink', 'aspectRatio'
];
const edges = {All: '', Horizontal: 'Horizontal', Vertical: 'Vertical', Top: 'Top', Right: 'Right', Bottom: 'Bottom', Left: 'Left'};
const enums = {alignItems: Align, alignSelf: Align, flexDirection: FlexDirection, flexWrap: Wrap, justifyContent: Justify, position: PositionType};
const capitalize = (value) => value[0].toUpperCase() + value.slice(1);

function flattenStyle(style) {
    return Array.isArray(style) ? Object.assign({}, ...style.map(flattenStyle)) : style || {};
}

function applyStyle(node, style) {
    for (const key of lengths) {
        if (style[key] != null) node['set' + capitalize(key)](style[key]);
    }
    for (const [key, table] of Object.entries(enums)) {
        if (!style[key]) continue;
        const value = style[key] === 'nowrap' ? 'NoWrap' : style[key].split('-').map(capitalize).join('');
        node[key === 'position' ? 'setPositionType' : 'set' + capitalize(key)](table[value]);
    }
    for (const [edge, suffix] of Object.entries(edges)) {
        const padding = style['padding' + suffix];
        const margin = style['margin' + suffix];
        const border = style['border' + suffix + 'Width'];
        if (padding != null) node.setPadding(Edge[edge], padding);
        if (margin != null) node.setMargin(Edge[edge], margin);
        if (border != null) node.setBorder(Edge[edge], border);
    }
    for (const edge of ['Top', 'Right', 'Bottom', 'Left']) {
        const offset = style[edge.toLowerCase()];
        if (offset != null) node.setPosition(Edge[edge], offset);
    }
    if (style.gap != null) node.setGap(Gutter.All, style.gap);
    if (style.rowGap != null) node.setGap(Gutter.Row, style.rowGap);
    if (style.columnGap != null) node.setGap(Gutter.Column, style.columnGap);
}

function buildTree(Yoga, element, identifiedNodes) {
    const node = Yoga.Node.create();
    const props = element.props ?? {};
    if (props.testID) identifiedNodes.set(props.testID, node);
    const style = flattenStyle(props.style);
    applyStyle(node, style);

    if (element.type === 'Text') {
        const fontSize = style.fontSize ?? 14;
        // Yoga lays out boxes. Use conservative text metrics in place of Android's font renderer.
        const textWidth = (element.children ?? []).join('').length * (fontSize * 0.62 + (style.letterSpacing ?? 0));
        const lineHeight = style.lineHeight ?? Math.ceil(fontSize * 1.35);
        node.setMeasureFunc((width, mode) => {
            const availableWidth = mode === MeasureMode.Undefined ? Infinity : Math.max(width, 1);
            const lines = Math.min(Math.max(1, Math.ceil(textWidth / availableWidth)), props.numberOfLines || Infinity);
            return {width: Math.min(textWidth, availableWidth), height: lines * lineHeight + 2};
        });
    } else {
        for (const child of element.children ?? []) {
            if (typeof child === 'object' && child !== null) {
                node.insertChild(buildTree(Yoga, child, identifiedNodes), node.getChildCount());
            }
        }
    }
    return node;
}

function findPage(elements) {
    for (const element of elements ?? []) {
        if (typeof element !== 'object' || element === null) continue;
        if (element.props?.testID === 'device-controls-page') return element;
        const page = findPage(element.children);
        if (page) return page;
    }
}

function bottomOfTree(node, parentTop = 0) {
    const top = parentTop + node.getComputedTop();
    let bottom = top + node.getComputedHeight();
    for (let index = 0; index < node.getChildCount(); index++) {
        bottom = Math.max(bottom, bottomOfTree(node.getChild(index), top));
    }
    return bottom;
}

function absoluteTop(node) {
    let top = 0;
    for (let ancestor = node; ancestor; ancestor = ancestor.getParent()) {
        top += ancestor.getComputedTop();
    }
    return top;
}

async function measureDeviceLayout(tree, width) {
    const Yoga = await (yoga ??= loadYoga());
    const page = findPage(Array.isArray(tree) ? tree : [tree]);
    if (!page?.children?.length) throw new Error('Device page content was not rendered.');
    const [contentView] = page.children;
    // The ScrollView mock exposes the content style on the scroll container.
    const content = {
        ...contentView,
        props: {...contentView.props, style: page.props.contentContainerStyle ?? contentView.props?.style}
    };
    const identifiedNodes = new Map();
    const layout = buildTree(Yoga, content, identifiedNodes);
    try {
        layout.setWidth(width);
        layout.calculateLayout(width, undefined, Direction.LTR);
        const regions = Object.fromEntries([...identifiedNodes].map(([id, node]) => [id, {
            top: absoluteTop(node),
            width: node.getComputedWidth(),
            height: node.getComputedHeight()
        }]));
        return {height: bottomOfTree(layout), regions};
    } finally {
        layout.freeRecursive();
    }
}

// Load Yoga in Node's real module environment outside the React Native Jest runtime.
module.exports = class DeviceLayoutEnvironment extends ReactNativeEnvironment {
    async setup() {
        await super.setup();
        this.global.measureDeviceLayout = measureDeviceLayout;
    }
};
