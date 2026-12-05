// 같이장부 Worker 입구. C5단계에서 텔레그램 webhook을 받도록 바뀝니다.
export default {
	fetch() {
		return new Response("같이장부가 동작하고 있어요.", {
			headers: { "content-type": "text/plain; charset=utf-8" },
		});
	},
} satisfies ExportedHandler;
