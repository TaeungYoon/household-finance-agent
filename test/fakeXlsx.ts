/** 테스트용 .xlsx 만들기: 칸 값만 있는 가장 단순한 파일. 숫자는 숫자 칸, 글자는 공유 문자열로 넣음 */
export async function makeXlsx(sheets: Record<string, (string | number)[][]>): Promise<Uint8Array> {
	const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
	const strings: string[] = [];
	const names = Object.keys(sheets);
	const files: [string, string][] = [
		[
			"xl/workbook.xml",
			`<workbook><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
		],
		[
			"xl/_rels/workbook.xml.rels",
			`<Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`,
		],
	];
	names.forEach((name, i) => {
		const rows = sheets[name].map((row, r) => {
			const cells = row.map((v, c) => {
				const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
				if (v === "") return `<c r="${ref}" s="1"/>`;
				if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
				return `<c r="${ref}" t="s"><v>${strings.push(v) - 1}</v></c>`;
			});
			return row.length ? `<row r="${r + 1}">${cells.join("")}</row>` : "";
		});
		files.push([
			`xl/worksheets/sheet${i + 1}.xml`,
			`<worksheet><cols><col min="1"/></cols><sheetData>${rows.join("")}</sheetData></worksheet>`,
		]);
	});
	files.push([
		"xl/sharedStrings.xml",
		`<sst>${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("")}</sst>`,
	]);
	return zip(files);
}

async function zip(files: [string, string][]): Promise<Uint8Array> {
	const body: number[] = [];
	const directory: number[] = [];
	const u16 = (n: number) => [n & 255, (n >> 8) & 255];
	const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)];
	for (const [name, text] of files) {
		const raw = new TextEncoder().encode(text);
		const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate-raw"));
		const packed = new Uint8Array(await new Response(stream).arrayBuffer());
		const path = [...new TextEncoder().encode(name)];
		// 버전, 플래그, 압축 방법(8=deflate), 시각, CRC(읽을 때 안 봄), 크기, 이름 길이, 추가 정보 길이
		const common = [
			...u16(20),
			...u16(0),
			...u16(8),
			...u32(0),
			...u32(0),
			...u32(packed.length),
			...u32(raw.length),
			...u16(path.length),
			...u16(0),
		];
		directory.push(...u32(0x02014b50), ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0));
		directory.push(...u32(0), ...u32(body.length), ...path);
		body.push(...u32(0x04034b50), ...common, ...path, ...packed);
	}
	const counts = [...u16(files.length), ...u16(files.length)];
	const end = [...u32(0x06054b50), ...u32(0), ...counts, ...u32(directory.length)];
	return new Uint8Array([...body, ...directory, ...end, ...u32(body.length), ...u16(0)]);
}
