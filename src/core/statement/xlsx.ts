/**
 * 엑셀(.xlsx) 파일에서 칸의 글자만 읽습니다 (B1). 서식·수식은 보지 않고, 수식 칸은 저장된 결과를 씁니다.
 * .xlsx는 XML 파일들을 묶은 ZIP이라, 압축 풀기는 Workers와 Node에 모두 있는 DecompressionStream으로 합니다.
 */

/** 명세서 파일을 읽을 수 없음. message는 사용자에게 보여 줄 수 있는 안내 */
export class StatementError extends Error {}

export interface SheetRows {
	name: string;
	/** rows[0]이 시트의 1번째 줄. 빈 줄은 빈 배열 */
	rows: string[][];
}

const BROKEN = "엑셀 파일이 깨졌거나 .xlsx 형식이 아니에요";

export async function readXlsx(data: Uint8Array): Promise<SheetRows[]> {
	if (data[0] === 0xd0 && data[1] === 0xcf)
		throw new StatementError(
			"옛 형식(.xls)이거나 비밀번호가 걸린 파일이에요. 엑셀에서 열어 비밀번호 없이 .xlsx로 다시 저장해 주세요",
		);
	const files = zipEntries(data);
	const read = async (path: string) => {
		const entry = files.get(path);
		return entry ? new TextDecoder().decode(await entry()) : null;
	};

	const workbook = await read("xl/workbook.xml");
	if (workbook == null) throw new StatementError(BROKEN);
	const targets = new Map<string, string>();
	for (const m of ((await read("xl/_rels/workbook.xml.rels")) ?? "").matchAll(
		/<Relationship\b([^>]*)>/g,
	)) {
		const target = attr(m[1], "Target") ?? "";
		targets.set(
			attr(m[1], "Id") ?? "",
			target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`,
		);
	}
	const shared = [
		...((await read("xl/sharedStrings.xml")) ?? "").matchAll(
			/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g,
		),
	].map((m) => textOf(m[1] ?? ""));

	const sheets: SheetRows[] = [];
	for (const m of workbook.matchAll(/<sheet\b([^>]*)>/g)) {
		const xml = await read(targets.get(attr(m[1], "r:id") ?? "") ?? "");
		if (xml != null) sheets.push({ name: attr(m[1], "name") ?? "", rows: sheetRows(xml, shared) });
	}
	if (!sheets.length) throw new StatementError(BROKEN);
	return sheets;
}

function sheetRows(xml: string, shared: string[]): string[][] {
	const rows: string[][] = [];
	for (const r of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
		const rowIndex = Number(attr(r[1], "r") ?? rows.length + 1) - 1;
		while (rows.length <= rowIndex) rows.push([]);
		const row = rows[rowIndex];
		for (const c of (r[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
			const letters = /^[A-Z]+/.exec(attr(c[1], "r") ?? "")?.[0];
			const column = letters
				? letters.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
				: row.length;
			while (row.length < column) row.push("");
			row[column] = cellText(attr(c[1], "t"), c[2] ?? "", shared);
		}
	}
	return rows;
}

function cellText(type: string | null, body: string, shared: string[]): string {
	if (type === "inlineStr") return textOf(body);
	const value = unescapeXml(/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
	return (type === "s" ? (shared[Number(value)] ?? "") : value).trim();
}

/** <t> 글자만 이어 붙임 (글자마다 서식이 다르면 여러 개). 발음 표기(<rPh>)는 뺌 */
function textOf(xml: string): string {
	return [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
		.map((m) => unescapeXml(m[1]))
		.join("")
		.trim();
}

function attr(attributes: string, name: string): string | null {
	const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
	return m ? unescapeXml(m[1] ?? m[2]) : null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function unescapeXml(text: string): string {
	return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
		if (name) return ENTITIES[name] ?? all;
		const code = hex ? Number.parseInt(hex, 16) : Number(dec);
		return code <= 0x10ffff ? String.fromCodePoint(code) : all;
	});
}

/** ZIP 목차(central directory)를 읽어 파일 이름 → 압축을 푸는 함수 */
function zipEntries(data: Uint8Array): Map<string, () => Promise<Uint8Array>> {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const files = new Map<string, () => Promise<Uint8Array>>();
	try {
		// 목차 위치는 파일 끝에 있음 (뒤에 설명글이 붙을 수 있어 거꾸로 찾음)
		let end = data.length - 22;
		while (view.getUint32(end, true) !== 0x06054b50) end--;
		let at = view.getUint32(end + 16, true);
		for (let i = view.getUint16(end + 10, true); i > 0; i--) {
			if (view.getUint32(at, true) !== 0x02014b50) throw new RangeError();
			const method = view.getUint16(at + 10, true);
			const size = view.getUint32(at + 20, true);
			const nameLength = view.getUint16(at + 28, true);
			const local = view.getUint32(at + 42, true);
			const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength));
			files.set(name, async () => {
				try {
					const start =
						local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
					const packed = data.slice(start, start + size);
					if (method === 0) return packed;
					const stream = new Blob([packed])
						.stream()
						.pipeThrough(new DecompressionStream("deflate-raw"));
					return new Uint8Array(await new Response(stream).arrayBuffer());
				} catch {
					throw new StatementError(BROKEN);
				}
			});
			at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
		}
	} catch {
		throw new StatementError(BROKEN);
	}
	return files;
}
