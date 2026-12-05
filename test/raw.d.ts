// 테스트에서 샘플 파일을 글자로 가져오기 (Vite의 ?raw)
declare module "*?raw" {
	const content: string;
	export default content;
}
