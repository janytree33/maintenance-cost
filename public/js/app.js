// 관리비 데이터는 브라우저에서 직접 DB에 접근하지 않고,
// 로그인 세션이 검증되는 서버 API(/api/maintenance-fees)를 통해서만 조회·저장합니다.

// -----------------------------------------------------------------
// 1. 네비게이션(화면 전환) 로직
// -----------------------------------------------------------------
document.getElementById('menu-dashboard').addEventListener('click', (e) => { e.preventDefault(); switchView('view-dashboard'); });
document.getElementById('menu-anomalies').addEventListener('click', (e) => { e.preventDefault(); switchView('view-anomalies'); });
document.getElementById('menu-history').addEventListener('click', (e) => {
    e.preventDefault();
    switchView('view-history');
    loadHistory(); // 화면을 전환할 때 DB에서 데이터를 불러옵니다.
});

function switchView(viewId) {
    // 상단 네비게이션 활성화 변경
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    
    let menuId = '';
    if (viewId === 'view-dashboard') menuId = 'menu-dashboard';
    else if (viewId === 'view-anomalies') menuId = 'menu-anomalies';
    else if (viewId === 'view-history') menuId = 'menu-history';
    
    document.getElementById(menuId)?.classList.add('active');

    // 뷰 숨기기 및 보이기
    document.getElementById('view-dashboard').classList.add('view-hidden');
    document.getElementById('view-anomalies').classList.add('view-hidden');
    document.getElementById('view-history').classList.add('view-hidden');
    
    const targetView = document.getElementById(viewId);
    if (targetView) targetView.classList.remove('view-hidden');
}


// -----------------------------------------------------------------
// 2. 모달 제어 로직
// -----------------------------------------------------------------
function showResultModal(message) {
    document.getElementById('modalMessage').innerHTML = message.replace(/\n/g, '<br>');
    document.getElementById('resultModal').style.display = 'flex';
}

function closeResultModal() {
    document.getElementById('resultModal').style.display = 'none';
}

function closeDetailModal() {
    document.getElementById('detailModal').style.display = 'none';
}


// -----------------------------------------------------------------
// 3. 업로드 및 파싱 로직
// -----------------------------------------------------------------
document.getElementById('uploadBtn').addEventListener('click', async () => {
    const fileInput = document.getElementById('htmlFileInput');
    if (!fileInput.files || fileInput.files.length === 0) {
        showResultModal("HTML 명세서 파일을 선택해주세요.");
        return;
    }

    let newCount = 0;
    let updateCount = 0;
    let errorMessages = [];

    // 업로드 중 버튼 비활성화
    const uploadBtn = document.getElementById('uploadBtn');
    uploadBtn.disabled = true;
    uploadBtn.innerHTML = '<span class="material-symbols-rounded">hourglass_empty</span> 처리 중...';

    for (const file of fileInput.files) {
        try {
            const htmlContent = await readFileAsText(file);
            const result = await parseAndSaveHTML(htmlContent);
            
            if (result.isUpdate) updateCount++;
            else newCount++;
        } catch (error) {
            console.error(`[${file.name}] 처리 오류:`, error);
            errorMessages.push(`- ${file.name}: ${error.message}`);
        }
    }

    const totalCount = newCount + updateCount;
    let finalMessage = `<strong>총 ${totalCount}건 업로드 완료</strong>\n(신규 저장 ${newCount}건, 중복 업데이트 ${updateCount}건)\n`;
    
    if (errorMessages.length > 0) {
        finalMessage += `\n<span style="color:red; font-size: 13px;">에러 발생 (${errorMessages.length}건):\n${errorMessages.join('\n')}</span>`;
    }

    showResultModal(finalMessage);
    fileInput.value = '';
    
    // 버튼 복구
    uploadBtn.disabled = false;
    uploadBtn.innerHTML = '<span class="material-symbols-rounded">upload</span> 명세서 파싱 및 저장';

    // 업로드 성공 시 즉시 통계와 내역 최신화
    if (newCount > 0 || updateCount > 0) {
        loadHistory();
    }
});

function readFileAsText(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.onerror = (e) => reject(new Error("파일 읽기 실패"));
        reader.readAsText(file);
    });
}

async function parseAndSaveHTML(htmlString) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlString, 'text/html');

    const topLeftEl = doc.querySelector('.top_left');
    const topRightEl = doc.querySelector('.top_right');

    if (!topLeftEl || !topRightEl) {
        throw new Error("명세서 양식이 아닙니다. (.top_left 또는 .top_right 없음)");
    }

    // 연월 추출
    const rawMonthText = topLeftEl.textContent;
    const monthMatch = rawMonthText.match(/(\d{4})년\s*(\d{1,2})월/);
    let billingMonth = null;
    if (monthMatch) {
        const year = monthMatch[1];
        const month = monthMatch[2].padStart(2, '0');
        billingMonth = `${year}${month}`;
    }

    // 호수 추출
    const roomText = topRightEl.textContent;
    const roomMatch = roomText.match(/(\d+)호/);
    let roomNumber = null;
    if (roomMatch) {
        roomNumber = roomMatch[1];
    }

    if (!billingMonth || !roomNumber) {
        throw new Error("연월 또는 호수 정보를 명확히 추출하지 못했습니다.");
    }

    const uniqueId = `${billingMonth}_${roomNumber}`;

    // 관리비 상세 항목 파싱
    const bottomRightEl = doc.querySelector('.bottom_right');
    const feeItems = [];
    const excludeWords = ['공급가액', '부 가 세', '과 세 합', '비과세합', '비 과 세', '기타항목'];

    if (bottomRightEl) {
        const rows = bottomRightEl.querySelectorAll('div[style*="clear:left"], div[style*="clear: left"]');
        
        rows.forEach(row => {
            const spans = row.querySelectorAll('span');
            if (spans.length >= 5) {
                const leftName = spans[0].textContent.trim();
                const leftAmountText = spans[1].textContent.trim();
                const rightName = spans[3].textContent.trim();
                const rightAmountText = spans[4].textContent.trim();

                const processItem = (name, amountText) => {
                    if (!name || name === '&nbsp;' || name === '') return;
                    if (excludeWords.some(word => name.includes(word))) return;

                    const amount = parseInt(amountText.replace(/[^0-9-]/g, ''), 10) || 0; // 마이너스(-) 기호 허용
                    if (amount !== 0) {
                        feeItems.push({ name, amount });
                    }
                };

                processItem(leftName, leftAmountText);
                processItem(rightName, rightAmountText);
            }
        });
    }

    renderUploadTable(billingMonth, roomNumber, feeItems);

    const record = {
        id: uniqueId,
        billing_month: billingMonth,
        room_number: roomNumber,
        fee_items: feeItems
    };

    const response = await fetch('/api/maintenance-fees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record)
    });

    if (response.status === 401) {
        window.location.reload();
        throw new Error('로그인이 필요합니다.');
    }

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(result.error || '데이터 저장에 실패했습니다.');
    }

    return { isUpdate: Boolean(result.isUpdate), uniqueId: result.id || uniqueId };
}

function renderUploadTable(month, room, items) {
    const container = document.getElementById('resultContainer');
    const title = document.getElementById('resultTitle');
    const tbody = document.getElementById('resultTableBody');

    container.style.display = 'block';
    title.textContent = `${month.substring(0,4)}년 ${month.substring(4,6)}월 - ${room}호 상세 내역 (가장 최근 처리됨)`;
    tbody.innerHTML = '';

    items.forEach(item => {
        const tr = document.createElement('tr');
        
        const tdName = document.createElement('td');
        tdName.textContent = item.name;
        
        const tdAmount = document.createElement('td');
        tdAmount.className = 'jt-num';
        tdAmount.textContent = item.amount.toLocaleString();

        tr.appendChild(tdName);
        tr.appendChild(tdAmount);
        tbody.appendChild(tr);
    });
}


// -----------------------------------------------------------------
// 4. 명세서 내역 (조회 및 필터링) 로직 (카드 & 비교 차트)
// -----------------------------------------------------------------
let cachedHistoryData = [];
let selectedForCompare = [];
let compareChartInstance = null;

async function loadHistory() {
    try {
        const response = await fetch('/api/maintenance-fees', {
            method: 'GET',
            headers: { 'Accept': 'application/json' }
        });

        if (response.status === 401) {
            window.location.reload();
            return;
        }

        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            console.error("데이터 불러오기 실패:", result.error || response.status);
            showResultModal(result.error || "관리비 내역을 불러오지 못했습니다.");
            return;
        }

        const data = Array.isArray(result.items) ? result.items : [];
        cachedHistoryData = data;
        populateFilters(data);
        renderHistoryCards();
        renderDashboardAnalytics();
    } catch (error) {
        console.error("데이터 불러오기 네트워크 오류:", error);
        showResultModal("서버와 통신하는 중 오류가 발생했습니다.");
    }
}

// --- 전역 상태 추가 ---
let selectedFilterItems = []; // 비어있으면 전체 보기

function populateFilters(data) {
    const monthSelect = document.getElementById('filterMonth');
    const roomSelect = document.getElementById('filterRoom');
    const dropdown = document.getElementById('itemMultiSelectDropdown');
    
    // 월별/호수별 고유값
    const months = [...new Set(data.map(d => d.billing_month))].sort((a, b) => b.localeCompare(a));
    const rooms = [...new Set(data.map(d => d.room_number))].sort();
    
    // 세부 항목 고유값
    const items = new Set();
    data.forEach(d => d.fee_items.forEach(f => items.add(f.name)));
    const sortedItems = Array.from(items).sort();

    // 월 필터 갱신
    const currentMonth = monthSelect.value;
    monthSelect.innerHTML = '<option value="ALL">전체 월</option>';
    months.forEach(m => {
        const option = document.createElement('option');
        option.value = m;
        option.textContent = `${m.substring(0,4)}년 ${m.substring(4,6)}월`;
        monthSelect.appendChild(option);
    });
    if (months.includes(currentMonth)) monthSelect.value = currentMonth;

    // 호수 필터 갱신
    const currentRoom = roomSelect.value;
    roomSelect.innerHTML = '<option value="ALL">전체 호수</option>';
    rooms.forEach(r => {
        const option = document.createElement('option');
        option.value = r;
        option.textContent = `${r}호`;
        roomSelect.appendChild(option);
    });
    if (rooms.includes(currentRoom)) roomSelect.value = currentRoom;

    // 세부 항목 필터(다중 선택) 갱신
    dropdown.innerHTML = '';
    
    // '전체 보기' 옵션
    const allRow = document.createElement('div');
    allRow.style.padding = '8px 16px';
    allRow.style.cursor = 'pointer';
    allRow.innerHTML = `<label style="display:flex; align-items:center; cursor:pointer;"><input type="checkbox" id="chkAllItems" ${selectedFilterItems.length === 0 ? 'checked' : ''} style="margin-right:8px;"> <strong>모든 항목 보기</strong></label>`;
    dropdown.appendChild(allRow);

    sortedItems.forEach(i => {
        const row = document.createElement('div');
        row.style.padding = '6px 16px';
        row.style.cursor = 'pointer';
        row.style.fontSize = '13px';
        const isChecked = selectedFilterItems.includes(i) ? 'checked' : '';
        row.innerHTML = `<label style="display:flex; align-items:center; cursor:pointer;"><input type="checkbox" class="chk-filter-item" value="${i}" ${isChecked} style="margin-right:8px;"> ${i}</label>`;
        dropdown.appendChild(row);
    });

    bindMultiSelectEvents();
}

function bindMultiSelectEvents() {
    const btn = document.getElementById('itemMultiSelectBtn');
    const dropdown = document.getElementById('itemMultiSelectDropdown');
    const label = document.getElementById('itemMultiSelectLabel');
    const chkAll = document.getElementById('chkAllItems');
    const chkItems = document.querySelectorAll('.chk-filter-item');

    // 드롭다운 토글
    btn.onclick = (e) => {
        e.stopPropagation();
        dropdown.style.display = dropdown.style.display === 'none' ? 'block' : 'none';
    };

    // 외부 클릭 시 닫기
    document.addEventListener('click', (e) => {
        if (!btn.contains(e.target) && !dropdown.contains(e.target)) {
            dropdown.style.display = 'none';
        }
    });

    const updateLabel = () => {
        if (selectedFilterItems.length === 0) {
            label.textContent = '모든 항목 보기';
            chkAll.checked = true;
        } else if (selectedFilterItems.length === 1) {
            label.textContent = selectedFilterItems[0];
            chkAll.checked = false;
        } else {
            label.textContent = `${selectedFilterItems[0]} 외 ${selectedFilterItems.length - 1}건`;
            chkAll.checked = false;
        }
        renderHistoryCards();
    };

    chkAll.addEventListener('change', (e) => {
        if (e.target.checked) {
            selectedFilterItems = [];
            chkItems.forEach(chk => chk.checked = false);
            updateLabel();
        } else {
            e.target.checked = true; // 전체 보기는 끌 수 없음 (개별 항목을 선택하면 자동으로 꺼짐)
        }
    });

    chkItems.forEach(chk => {
        chk.addEventListener('change', () => {
            selectedFilterItems = Array.from(chkItems).filter(c => c.checked).map(c => c.value);
            updateLabel();
        });
    });
}

document.getElementById('filterMonth').addEventListener('change', renderHistoryCards);
document.getElementById('filterRoom').addEventListener('change', renderHistoryCards);

function renderHistoryCards() {
    const monthFilter = document.getElementById('filterMonth').value;
    const roomFilter = document.getElementById('filterRoom').value;
    const container = document.getElementById('historyCardsContainer');
    
    container.innerHTML = '';
    
    // 체크박스 초기화
    selectedForCompare = [];
    updateCompareBtn();

    let filteredData = cachedHistoryData;
    
    if (monthFilter !== 'ALL') {
        filteredData = filteredData.filter(item => item.billing_month === monthFilter);
    }
    
    if (roomFilter !== 'ALL') {
        filteredData = filteredData.filter(item => item.room_number === roomFilter);
    }

    if (filteredData.length === 0) {
        container.innerHTML = `<div style="text-align:center; padding: 32px; color: #8A92A3; background: #fff; border: 1px solid #E4E5E8; border-radius: 8px;">조건에 맞는 내역이 없습니다.</div>`;
        return;
    }

    // 모든 카드의 항목을 동일한 위치에 그리기 위해 고유 항목 추출
    const allItemNames = new Set();
    filteredData.forEach(record => {
        record.fee_items.forEach(fee => {
            allItemNames.add(fee.name);
        });
    });
    
    // 선택된 항목만 렌더링하거나, 전체 렌더링
    const isFiltered = selectedFilterItems.length > 0;
    const fixedColumns = isFiltered ? [...selectedFilterItems].sort() : Array.from(allItemNames).sort();

    filteredData.forEach(item => {
        const totalAmount = item.fee_items.reduce((sum, fee) => sum + fee.amount, 0);
        const titleStr = `${item.billing_month.substring(0,4)}년 ${item.billing_month.substring(4,6)}월 - ${item.room_number}호`;
        
        // 빠른 검색을 위한 Map 생성
        const itemMap = {};
        item.fee_items.forEach(fee => {
            itemMap[fee.name] = fee.amount;
        });
        
        const card = document.createElement('div');
        card.style.border = '1px solid var(--jt-color-border, #E4E5E8)';
        card.style.borderRadius = 'var(--jt-r-md, 8px)';
        card.style.padding = 'var(--jt-space-4, 16px)';
        card.style.backgroundColor = '#FAFAFA';

        // 카드 상단 (체크박스, 제목, 총액)
        const header = document.createElement('div');
        header.style.display = 'flex';
        header.style.justifyContent = 'space-between';
        header.style.alignItems = 'center';
        header.style.marginBottom = '12px';
        header.style.paddingBottom = '12px';
        header.style.borderBottom = '1px dashed #D1D5DB';

        const titleDiv = document.createElement('div');
        titleDiv.style.display = 'flex';
        titleDiv.style.alignItems = 'center';
        titleDiv.style.gap = '12px';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.style.width = '18px';
        checkbox.style.height = '18px';
        checkbox.addEventListener('change', (e) => {
            if (e.target.checked) {
                // 다중 비교 허용 (개수 제한 해제)
                selectedForCompare.push(item);
            } else {
                selectedForCompare = selectedForCompare.filter(i => i.id !== item.id);
            }
            updateCompareBtn();
        });

        const titleText = document.createElement('strong');
        titleText.style.fontSize = '15px';
        titleText.textContent = titleStr;

        titleDiv.appendChild(checkbox);
        titleDiv.appendChild(titleText);

        const totalText = document.createElement('div');
        totalText.innerHTML = `<span style="font-size: 12px; color: #5C6370; margin-right: 8px;">총 청구 금액</span><strong style="color: var(--jt-color-accent, #305CDE); font-size: 16px;" class="jt-num">${totalAmount.toLocaleString()}원</strong>`;

        header.appendChild(titleDiv);
        header.appendChild(totalText);

        // 카드 하단 (그리드 형태의 세부 항목)
        const grid = document.createElement('div');
        grid.style.display = 'grid';
        grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(200px, 1fr))';
        grid.style.gap = '8px 16px';
        grid.style.fontSize = '13px';

        fixedColumns.forEach(colName => {
            const amount = itemMap[colName] || 0;
            const row = document.createElement('div');
            row.style.display = 'flex';
            row.style.justifyContent = 'space-between';
            
            if (amount === 0) {
                row.innerHTML = `<span style="color:#A0AABF;">${colName}</span> <span class="jt-num" style="color:#A0AABF;">-</span>`;
            } else {
                const colorStyle = amount < 0 ? 'color: var(--jt-color-accent, #305CDE); font-weight: 500;' : '';
                row.innerHTML = `<span style="color:#5C6370; font-weight: ${isFiltered ? '600' : 'normal'};">${colName}</span> 
                <span class="jt-num" style="${colorStyle}; font-size: ${isFiltered ? '15px' : '13px'}; font-weight: ${isFiltered ? '600' : 'normal'}; color: ${isFiltered ? '#1F2328' : 'inherit'};">${amount.toLocaleString()}</span>`;
            }
            
            grid.appendChild(row);
        });

        card.appendChild(header);
        card.appendChild(grid);
        container.appendChild(card);
    });
}

function updateCompareBtn() {
    const btn = document.getElementById('compareBtn');
    if (selectedForCompare.length >= 2) {
        btn.disabled = false;
        btn.innerHTML = `<span class="material-symbols-rounded">bar_chart</span> ${selectedForCompare.length}개 다중 비교 차트 보기`;
    } else {
        btn.disabled = true;
        btn.innerHTML = `<span class="material-symbols-rounded">bar_chart</span> 비교할 2개 이상을 체크하세요 (${selectedForCompare.length})`;
    }
}

// -----------------------------------------------------------------
// 5. 차트 그리기 로직 (비교 모달)
// -----------------------------------------------------------------
document.getElementById('compareBtn').addEventListener('click', openCompareModal);

function openCompareModal() {
    if (selectedForCompare.length < 2) return;
    
    document.getElementById('compareModal').style.display = 'flex';
    
    // 모든 선택된 데이터의 고유 항목(Labels) 추출
    const allNames = new Set();
    selectedForCompare.forEach(item => {
        item.fee_items.forEach(f => allNames.add(f.name));
    });
    const baseLabels = Array.from(allNames).sort();

    // 콤보박스 세팅
    const select = document.getElementById('compareItemFilter');
    const prevValue = select.value;
    select.innerHTML = '<option value="ALL">전체 항목 보기</option>';
    baseLabels.forEach(name => {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        select.appendChild(opt);
    });
    // 이전 선택 유지 (있을 경우만)
    if (prevValue === 'ALL' || baseLabels.includes(prevValue)) {
        select.value = prevValue;
    }

    // 차트 그리기 함수 분리
    const drawCompareChart = () => {
        const filterVal = select.value;
        const labels = filterVal === 'ALL' ? baseLabels : [filterVal];

        const colors = [
            { bg: 'rgba(54, 162, 235, 0.7)', border: 'rgb(54, 162, 235)' },
            { bg: 'rgba(255, 99, 132, 0.7)', border: 'rgb(255, 99, 132)' },
            { bg: 'rgba(75, 192, 192, 0.7)', border: 'rgb(75, 192, 192)' },
            { bg: 'rgba(255, 159, 64, 0.7)', border: 'rgb(255, 159, 64)' },
            { bg: 'rgba(153, 102, 255, 0.7)', border: 'rgb(153, 102, 255)' },
            { bg: 'rgba(255, 205, 86, 0.7)', border: 'rgb(255, 205, 86)' },
            { bg: 'rgba(201, 203, 207, 0.7)', border: 'rgb(201, 203, 207)' }
        ];

        const datasets = selectedForCompare.map((item, index) => {
            const label = `${item.billing_month.substring(0,4)}.${item.billing_month.substring(4,6)} ${item.room_number}호`;
            const data = labels.map(name => {
                const found = item.fee_items.find(f => f.name === name);
                return found ? found.amount : 0;
            });
            const color = colors[index % colors.length];
            return {
                label: label,
                data: data,
                backgroundColor: color.bg,
                borderColor: color.border,
                borderWidth: 1
            };
        });

        const ctx = document.getElementById('compareChart').getContext('2d');
        if (compareChartInstance) compareChartInstance.destroy();
        
        compareChartInstance = new Chart(ctx, {
            type: 'bar',
            data: { labels: labels, datasets: datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                indexAxis: 'y',
                scales: {
                    x: {
                        beginAtZero: true,
                        ticks: { callback: function(value) { return value.toLocaleString() + '원'; } }
                    }
                },
                plugins: {
                    tooltip: {
                        callbacks: {
                            label: function(context) {
                                let label = context.dataset.label || '';
                                if (label) label += ': ';
                                if (context.parsed.x !== null) label += context.parsed.x.toLocaleString() + '원';
                                return label;
                            }
                        }
                    }
                }
            }
        });
    };

    // 콤보박스 이벤트 바인딩
    select.removeEventListener('change', select._changeHandler);
    select._changeHandler = drawCompareChart;
    select.addEventListener('change', drawCompareChart);

    drawCompareChart();
}

function closeCompareModal() {
    document.getElementById('compareModal').style.display = 'none';
}

// -----------------------------------------------------------------
// AI 어시스턴트(제미나이) 채팅 로직
// -----------------------------------------------------------------
document.getElementById('askAiBtn')?.addEventListener('click', () => {
    document.getElementById('aiChatModal').style.display = 'flex';
});

function closeAiChatModal() {
    document.getElementById('aiChatModal').style.display = 'none';
}

const chatInput = document.getElementById('aiChatInput');
const chatSendBtn = document.getElementById('aiChatSendBtn');
const chatHistory = document.getElementById('aiChatHistory');

function addChatMessage(message, isUser = false) {
    const bubble = document.createElement('div');
    bubble.style.padding = '12px 16px';
    bubble.style.borderRadius = '12px';
    bubble.style.maxWidth = '80%';
    bubble.style.fontSize = '14px';
    bubble.style.lineHeight = '1.5';
    
    if (isUser) {
        bubble.style.alignSelf = 'flex-end';
        bubble.style.backgroundColor = '#1F2328';
        bubble.style.color = '#fff';
        bubble.style.borderBottomRightRadius = '2px';
        bubble.textContent = message;
    } else {
        bubble.style.alignSelf = 'flex-start';
        bubble.style.backgroundColor = '#fff';
        bubble.style.color = '#1F2328';
        bubble.style.border = '1px solid var(--jt-color-border)';
        bubble.style.borderBottomLeftRadius = '2px';
        bubble.innerHTML = message; // 마크다운 등 처리를 위해 HTML 허용 가능
    }
    
    chatHistory.appendChild(bubble);
    chatHistory.scrollTop = chatHistory.scrollHeight;
}

async function sendAiMessage() {
    const prompt = chatInput.value.trim();
    if (!prompt) return;
    
    // 사용자 메시지 화면에 추가
    addChatMessage(prompt, true);
    chatInput.value = '';
    
    // 로딩 메시지
    const loadingId = 'loading-' + Date.now();
    const loadingBubble = document.createElement('div');
    loadingBubble.id = loadingId;
    loadingBubble.style.alignSelf = 'flex-start';
    loadingBubble.style.padding = '12px 16px';
    loadingBubble.style.fontSize = '14px';
    loadingBubble.style.color = '#8A92A3';
    loadingBubble.innerHTML = '<span class="material-symbols-rounded" style="animation: spin 2s linear infinite;">hourglass_empty</span> 분석 중입니다...';
    chatHistory.appendChild(loadingBubble);
    chatHistory.scrollTop = chatHistory.scrollHeight;
    
    try {
        // 현재 화면의 '이상 감지 알림' 내용 수집
        const alertsContainer = document.getElementById('anomalyAlertsContainer');
        const contextText = alertsContainer ? alertsContainer.innerText : '';

        // 클라우드플레어 Functions API 호출
        const response = await fetch('/api/ask-ai', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt, context: contextText })
        });
        
        const data = await response.json();
        
        // 로딩 제거
        document.getElementById(loadingId)?.remove();
        
        if (response.ok) {
            // 줄바꿈을 <br>로 변환하여 표시
            addChatMessage(data.answer.replace(/\n/g, '<br>'));
        } else {
            addChatMessage('⚠️ 오류가 발생했습니다: ' + (data.error || '알 수 없는 오류'));
        }
    } catch (err) {
        document.getElementById(loadingId)?.remove();
        addChatMessage('⚠️ 네트워크 오류가 발생했습니다. (' + err.message + ')');
    }
}

chatSendBtn?.addEventListener('click', sendAiMessage);
chatInput?.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') sendAiMessage();
});

function closeDetailModal() {
    // 이제 안쓰지만 에러 방지용
}

// -----------------------------------------------------------------
// 6. 대시보드 통계 및 이상 급등 알림 로직
// -----------------------------------------------------------------
Chart.register(ChartDataLabels);
Chart.defaults.set('plugins.datalabels', {
    color: '#333',
    font: { weight: 'bold', size: 11 },
    formatter: function(value) {
        if (value === 0) return '';
        if (value >= 10000) return Math.round(value/10000).toLocaleString() + '만';
        return value.toLocaleString();
    }
});

let chartInstances = {};

function renderDashboardAnalytics() {
    if (!cachedHistoryData || cachedHistoryData.length === 0) return;

    // 데이터 복사 및 정렬 (월 오름차순)
    const fullSortedData = [...cachedHistoryData].sort((a, b) => a.billing_month.localeCompare(b.billing_month));
    const allRooms = [...new Set(fullSortedData.map(d => d.room_number))].sort();
    const allMonths = [...new Set(fullSortedData.map(d => d.billing_month))];

    // 1. 이상 급등 알림 (전체 데이터 기반 분석)
    checkAnomalies(fullSortedData, allRooms);

    // 차트용 데이터는 최근 12개월로 제한
    const MAX_MONTHS = 12;
    const recentMonths = allMonths.slice(-MAX_MONTHS);
    const recentData = fullSortedData.filter(d => recentMonths.includes(d.billing_month));

    // 2. 월별 총 관리비 추이 (Grouped Bar)
    drawMonthlyTotalChart(recentData, recentMonths, allRooms);

    // 3. 호수별 누적 관리비 비중 (Doughnut)
    drawRoomShareChart(recentData, allRooms);

    // 4. 세부 항목별 추이 콤보박스 업데이트 및 렌더링
    updateItemSelectAndDraw(recentData, recentMonths, allRooms);

    // 5. 전체 항목 비중 누적 (Doughnut)
    drawItemShareChart(recentData);
}

function checkAnomalies(sortedData, allRooms) {
    const alertsContainer = document.getElementById('anomalyAlertsContainer');
    alertsContainer.innerHTML = '';
    
    // 알림들을 모아둘 배열
    const alertList = [];

    allRooms.forEach(room => {
        const roomData = sortedData.filter(d => d.room_number === room);
        const historicalItems = new Set();
        if (roomData.length > 0) {
            roomData[0].fee_items.forEach(f => historicalItems.add(f.name));
        }

        for (let i = 1; i < roomData.length; i++) {
            const prev = roomData[i-1];
            const curr = roomData[i];
            const monthStr = `${curr.billing_month.substring(0,4)}년 ${curr.billing_month.substring(4,6)}월`;
            
            // 1. 총액 이상 급등 감지
            const prevTotal = prev.fee_items.reduce((sum, fee) => sum + fee.amount, 0);
            const currTotal = curr.fee_items.reduce((sum, fee) => sum + fee.amount, 0);

            if (prevTotal > 0) {
                const increaseRatio = (currTotal - prevTotal) / prevTotal;
                const increaseAmt = currTotal - prevTotal;
                
                if (increaseRatio >= 0.20 && increaseAmt >= 50000) {
                    const percent = Math.round(increaseRatio * 100);
                    
                    const alertEl = document.createElement('div');
                    alertEl.className = 'anomaly-alert-item';
                    alertEl.setAttribute('data-type', 'total');
                    alertEl.setAttribute('data-room', room);
                    alertEl.style.backgroundColor = '#FEF2F2';
                    alertEl.style.border = '1px solid #FCA5A5';
                    alertEl.style.color = '#991B1B';
                    alertEl.style.padding = '12px 16px';
                    alertEl.style.borderRadius = '8px';
                    alertEl.style.display = 'flex';
                    alertEl.style.alignItems = 'center';
                    alertEl.style.fontSize = '14px';
                    
                    alertEl.innerHTML = `<span class="material-symbols-rounded" style="margin-right: 8px; color: #DC2626;">warning</span>
                        <strong>[총액 급등]</strong>&nbsp; ${room}호의 ${monthStr} 관리비 총액이 전월 대비 <strong>${percent}% (${increaseAmt.toLocaleString()}원)</strong> 증가했습니다.`;
                    
                    alertList.push({ month: curr.billing_month, el: alertEl });
                }
            }

            // 2. 세부 항목별 이상 감지
            const prevItemMap = {};
            prev.fee_items.forEach(fee => prevItemMap[fee.name] = fee.amount);

            curr.fee_items.forEach(currFee => {
                const prevAmt = prevItemMap[currFee.name] || 0;
                const currAmt = currFee.amount;
                
                const absPrevAmt = Math.abs(prevAmt);
                const absCurrAmt = Math.abs(currAmt);

                if (absPrevAmt > 0) {
                    const ratio = (absCurrAmt - absPrevAmt) / absPrevAmt;
                    const diff = absCurrAmt - absPrevAmt;
                    
                    if (ratio >= 0.40 && diff >= 30000) {
                        const percent = Math.round(ratio * 100);
                        const alertEl = document.createElement('div');
                        alertEl.className = 'anomaly-alert-item';
                        alertEl.setAttribute('data-type', 'item');
                        alertEl.setAttribute('data-room', room);
                        alertEl.style.backgroundColor = '#FFFBEB';
                        alertEl.style.border = '1px solid #FDE68A';
                        alertEl.style.color = '#92400E';
                        alertEl.style.padding = '12px 16px';
                        alertEl.style.borderRadius = '8px';
                        alertEl.style.display = 'flex';
                        alertEl.style.alignItems = 'center';
                        alertEl.style.fontSize = '14px';
                        
                        alertEl.innerHTML = `<span class="material-symbols-rounded" style="margin-right: 8px; color: #D97706;">trending_up</span>
                            <strong>[항목 급등]</strong>&nbsp; ${room}호 ${monthStr} <strong>'${currFee.name}'</strong> 금액이 전월 대비 <strong>${percent}% (${diff.toLocaleString()}원)</strong> 변동했습니다. (전월 ${prevAmt.toLocaleString()}원 ➔ 당월 ${currAmt.toLocaleString()}원)`;
                        
                        alertList.push({ month: curr.billing_month, el: alertEl });
                    }
                } else if (absPrevAmt === 0 && absCurrAmt >= 50000) {
                    const alertEl = document.createElement('div');
                    alertEl.className = 'anomaly-alert-item';
                    alertEl.setAttribute('data-type', 'new');
                    alertEl.setAttribute('data-room', room);
                    alertEl.style.padding = '12px 16px';
                    alertEl.style.borderRadius = '8px';
                    alertEl.style.display = 'flex';
                    alertEl.style.alignItems = 'center';
                    alertEl.style.fontSize = '14px';

                    if (historicalItems.has(currFee.name)) {
                        alertEl.style.backgroundColor = '#F8FAFC';
                        alertEl.style.border = '1px solid #CBD5E1';
                        alertEl.style.color = '#334155';
                        alertEl.innerHTML = `<span class="material-symbols-rounded" style="margin-right: 8px; color: #64748B;">info</span>
                            <strong>[재청구 알림]</strong>&nbsp; ${room}호 ${monthStr}에 <strong>'${currFee.name}'</strong> 항목이 다시 청구되었습니다. (${currAmt.toLocaleString()}원)`;
                    } else {
                        alertEl.style.backgroundColor = '#F0FDF4';
                        alertEl.style.border = '1px solid #86EFAC';
                        alertEl.style.color = '#166534';
                        alertEl.innerHTML = `<span class="material-symbols-rounded" style="margin-right: 8px; color: #16A34A;">new_releases</span>
                            <strong>[신규 청구]</strong>&nbsp; ${room}호 ${monthStr}에 과거 내역에 없던 <strong>'${currFee.name}'</strong> 항목이 <strong>${currAmt.toLocaleString()}원</strong> 최초 청구되었습니다.`;
                    }
                    
                    alertList.push({ month: curr.billing_month, el: alertEl });
                }
                
                historicalItems.add(currFee.name);
            });
        }
    });

    if (alertList.length > 0) {
        alertList.sort((a, b) => b.month.localeCompare(a.month));
        alertList.forEach(item => alertsContainer.appendChild(item.el));
        
        alertsContainer.style.display = 'flex';
        alertsContainer.style.flexDirection = 'column';
        alertsContainer.style.gap = '8px';
    } else {
        alertsContainer.style.display = 'block';
        alertsContainer.innerHTML = `<div class="empty-message" style="padding: 60px 0;">
            <span class="material-symbols-rounded" style="font-size: 48px; color: #E4E5E8; margin-bottom: 16px; display: block;">task_alt</span>
            이번 달에는 급등하거나 새로 추가된 청구 항목이 없습니다. ✨
        </div>`;
    }

    // 필터 영역 호수 콤보박스 채우기
    const roomSelect = document.getElementById('anomalyRoomFilter');
    const currentRoom = roomSelect.value;
    roomSelect.innerHTML = '<option value="ALL">전체 호수</option>';
    allRooms.forEach(r => {
        const option = document.createElement('option');
        option.value = r;
        option.textContent = `${r}호`;
        roomSelect.appendChild(option);
    });
    if (allRooms.includes(currentRoom)) {
        roomSelect.value = currentRoom;
    }

    // 필터 이벤트 갱신
    bindAnomalyFilterEvents();
}

function bindAnomalyFilterEvents() {
    const btns = document.querySelectorAll('#anomalyFilterBtns button');
    const roomSelect = document.getElementById('anomalyRoomFilter');
    const items = document.querySelectorAll('.anomaly-alert-item');
    
    if (!btns || btns.length === 0) return;

    const applyFilters = () => {
        const activeBtn = document.querySelector('#anomalyFilterBtns button.active');
        const filterType = activeBtn ? activeBtn.getAttribute('data-filter') : 'all';
        const filterRoom = roomSelect.value;

        let visibleCount = 0;
        items.forEach(item => {
            const matchType = (filterType === 'all') || (item.getAttribute('data-type') === filterType);
            const matchRoom = (filterRoom === 'ALL') || (item.getAttribute('data-room') === filterRoom);
            
            if (matchType && matchRoom) {
                item.style.display = 'flex';
                visibleCount++;
            } else {
                item.style.display = 'none';
            }
        });

        // 결과가 0건일 때 처리 방안 추가 가능 (현재는 그냥 모두 숨겨짐)
    };

    btns.forEach(btn => {
        btn.onclick = (e) => {
            btns.forEach(b => {
                b.classList.remove('active');
                b.style.backgroundColor = 'transparent';
                b.style.color = 'inherit';
            });
            const targetBtn = e.currentTarget;
            targetBtn.classList.add('active');
            targetBtn.style.backgroundColor = '#1F2328';
            targetBtn.style.color = '#fff';
            
            applyFilters();
        };
    });

    roomSelect.removeEventListener('change', applyFilters); // 중복 방지
    roomSelect.addEventListener('change', applyFilters);

    // 초기 활성화 상태 적용
    applyFilters();
}

function drawMonthlyTotalChart(sortedData, allMonths, allRooms) {
    const ctx = document.getElementById('chartMonthlyTotal').getContext('2d');
    if (chartInstances['monthlyTotal']) chartInstances['monthlyTotal'].destroy();

    const colors = ['rgba(54, 162, 235, 0.7)', 'rgba(255, 99, 132, 0.7)', 'rgba(75, 192, 192, 0.7)'];

    const datasets = allRooms.map((room, idx) => {
        const data = allMonths.map(month => {
            const record = sortedData.find(d => d.room_number === room && d.billing_month === month);
            return record ? record.fee_items.reduce((sum, fee) => sum + fee.amount, 0) : 0;
        });
        return {
            label: `${room}호`,
            data: data,
            backgroundColor: colors[idx % colors.length]
        };
    });

    const labels = allMonths.map(m => `${m.substring(2,4)}년 ${m.substring(4,6)}월`);

    chartInstances['monthlyTotal'] = new Chart(ctx, {
        type: 'bar',
        data: { labels, datasets },
        options: {
            responsive: true, maintainAspectRatio: false,
            scales: { y: { beginAtZero: true } }
        }
    });
}

function drawRoomShareChart(sortedData, allRooms) {
    const ctx = document.getElementById('chartRoomShare').getContext('2d');
    if (chartInstances['roomShare']) chartInstances['roomShare'].destroy();

    const data = allRooms.map(room => {
        const roomData = sortedData.filter(d => d.room_number === room);
        return roomData.reduce((sum, item) => sum + item.fee_items.reduce((s, f) => s + f.amount, 0), 0);
    });

    chartInstances['roomShare'] = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: allRooms.map(r => `${r}호`),
            datasets: [{
                data: data,
                backgroundColor: ['rgba(54, 162, 235, 0.7)', 'rgba(255, 99, 132, 0.7)', 'rgba(255, 205, 86, 0.7)']
            }]
        },
        options: { responsive: true, maintainAspectRatio: false }
    });
}

function updateItemSelectAndDraw(sortedData, allMonths, allRooms) {
    const select = document.getElementById('analyticsItemSelect');
    
    // 항목 수집
    const allItemNames = new Set();
    sortedData.forEach(record => record.fee_items.forEach(fee => allItemNames.add(fee.name)));
    const items = Array.from(allItemNames).sort();

    // 기존 선택값 유지
    const currentVal = select.value;
    select.innerHTML = '';
    items.forEach(item => {
        const option = document.createElement('option');
        option.value = item;
        option.textContent = item;
        select.appendChild(option);
    });
    if (items.includes(currentVal)) select.value = currentVal;
    else if (items.length > 0) select.value = items[0];

    // 그리기 및 이벤트 바인딩
    const drawItemTrend = () => {
        const selectedItem = select.value;
        const ctx = document.getElementById('chartItemTrend').getContext('2d');
        if (chartInstances['itemTrend']) chartInstances['itemTrend'].destroy();

        const colors = ['rgba(54, 162, 235, 1)', 'rgba(255, 99, 132, 1)'];
        const datasets = allRooms.map((room, idx) => {
            const data = allMonths.map(month => {
                const record = sortedData.find(d => d.room_number === room && d.billing_month === month);
                if (!record) return 0;
                const fee = record.fee_items.find(f => f.name === selectedItem);
                return fee ? fee.amount : 0;
            });
            return {
                label: `${room}호`,
                data: data,
                borderColor: colors[idx % colors.length],
                backgroundColor: colors[idx % colors.length],
                tension: 0.1,
                fill: false
            };
        });

        const labels = allMonths.map(m => `${m.substring(4,6)}월`);

        chartInstances['itemTrend'] = new Chart(ctx, {
            type: 'line',
            data: { labels, datasets },
            options: { responsive: true, maintainAspectRatio: false }
        });
    };

    // 중복 바인딩 방지
    select.removeEventListener('change', select._changeHandler);
    select._changeHandler = drawItemTrend;
    select.addEventListener('change', drawItemTrend);
    
    drawItemTrend();
}

function drawItemShareChart(sortedData) {
    const ctx = document.getElementById('chartItemShare').getContext('2d');
    if (chartInstances['itemShare']) chartInstances['itemShare'].destroy();

    const itemTotals = {};
    sortedData.forEach(record => {
        record.fee_items.forEach(fee => {
            if (fee.amount > 0) { // 마이너스 항목은 원형 차트에서 제외하거나 별도 처리
                itemTotals[fee.name] = (itemTotals[fee.name] || 0) + fee.amount;
            }
        });
    });

    // 상위 5개 항목만 뽑고 나머지는 '기타'로 묶기
    const sortedItems = Object.entries(itemTotals).sort((a, b) => b[1] - a[1]);
    const topItems = sortedItems.slice(0, 5);
    const otherSum = sortedItems.slice(5).reduce((sum, [, amt]) => sum + amt, 0);

    const labels = topItems.map(i => i[0]);
    const data = topItems.map(i => i[1]);
    
    if (otherSum > 0) {
        labels.push('기타');
        data.push(otherSum);
    }

    chartInstances['itemShare'] = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: labels,
            datasets: [{
                data: data,
                backgroundColor: [
                    'rgba(54, 162, 235, 0.7)', 'rgba(255, 99, 132, 0.7)',
                    'rgba(255, 205, 86, 0.7)', 'rgba(75, 192, 192, 0.7)',
                    'rgba(153, 102, 255, 0.7)', 'rgba(201, 203, 207, 0.7)'
                ]
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'right' }
            }
        }
    });
}

// 앱 초기화
window.addEventListener('DOMContentLoaded', () => {
    loadHistory(); // 데이터를 먼저 불러오고 렌더링
});
