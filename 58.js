const puppeteer = require('puppeteer')
const fs = require('fs')
const crypto = require('crypto')

const url = "https://zjk.lianjia.com/ershoufang/shacheng/"
const file_path = './lianjia.csv'

// const url = "https://m.58.com/dcrxjzjkhlx/ershoufang/";
// //window.__NUXT__.data[0].defaultList.data.list[5].info.sojInfo

// for(var idx = 0; idx < 32; idx++){
//     var a = 0
//     try{
//         a = window.__NUXT__.data[0].defaultList.data.list[idx].info.sojInfo.esf_id
//     }catch(err){
//         a = -1
//     }
//     console.log(idx + "::::::::" + a)
// }
// window.__NUXT__.data[0].defaultList.data.list.length
// window.__NUXT__.data[0].defaultList.hasMore
// //https://m.58.com/zjk/ershoufang/47850031954347x.shtml

// //window.__NUXT__.data[0].viewData
// //window.__NUXT__.data[0].guessData

let create = () => {
    const header_names = ["房屋编号", "数据编号", "价格", "单位价格", "小区", "县", "镇", "代理人", "代理公司", "联系电话", "房屋户型", "楼层", "建筑面积",
    "户型结构", "套内面积", "建筑类型", "朝向", "建筑结构", "装修情况","梯户比例", "配备电梯", "挂牌时间", "交易权属", "上次交易",
    "房屋用途", "房屋年限", "产权所属", "抵押信息", "房本备件","更新时间"]

    let csvContent = "data:text/csv;charset=utf-8,"
    csvContent = ""

    header_names.forEach((header)=> csvContent += header+"\t" )
    csvContent = csvContent + "\r\n"
    try {
        const data = fs.writeFileSync(file_path, csvContent)
    } catch (err) {
        console.error(err)
    }
}

if (!fs.existsSync(file_path)) {
    create()
}
const data = fs.readFileSync(file_path, 'utf-8')
const lines = data.split('\n')
let house_id_hash = []
if(lines.length > 1){
    lines.shift()
    lines.forEach(line => {
        let house_id = line.split('\t')[0]
        let house_hash = line.split('\t')[1]
        house_id_hash[house_id] = house_hash
    })
}


(async () => {
    const browser = await puppeteer.launch({
        headless: true,
        defaultViewport: null,
        args: [
            '--window-size=1920,1080', '--no-sandbox'
        ],
    })
    const page = await browser.newPage()
    // await page.setRequestInterception(true)
    // page.on('request', (req) => {
    //     if(req.resourceType() === 'image'){
    //         req.abort();
    //     }
    //     else {
    //         req.continue();
    //     }
    // })
    await page.goto(url, { waitUntil: 'networkidle0'})
    let pn_arr = await page.$$eval('div.page-box > a', (arr) => arr.map((el)=> el.text))
    pc = pn_arr[pn_arr.length - 1]
    if(pn_arr[pn_arr.length - 1] == '下一页') pc = pn_arr[pn_arr.length - 2]
    let house_pages = []
    for(let pn = 1; pn <= pc; pn++){
        await page.goto(url+"pg"+pn, { waitUntil: 'networkidle0'})
        let house_list = await page.$$eval('.leftContent > ul > li', (arr) => arr.map((el)=> el.firstElementChild.href))
        house_list.forEach(el=>house_pages.push(el))
    }
    for(let house_idx = 0; house_idx < house_pages.length; house_idx++){
        await page.goto(house_pages[house_idx], { waitUntil: 'networkidle0'})
        let house_id = house_pages[house_idx].split('/')[4].split('.')[0]
        let price = await page.$eval('.content > div.price > span.total', el => el.innerText)
        let unit_price = await page.$eval('.unitPrice > span', el => el.innerText)
        let community_name = await page.$eval('.aroundInfo > .communityName > a.info', el => el.innerText)
        let county_name = await page.$eval('.areaName > .info > a:nth-child(1)', el => el.innerText)
        let town_name = await page.$eval('.areaName > .info > a:nth-child(2)', el => el.innerText)
        let agent_name = await page.$eval('#zuanzhan > div > div > div > div > div > a', el => el.innerText)
        let agent_company = await page.$eval('#zuanzhan > div > div > div> div> div > div', el => el.innerText)
        let agent_call = await page.$eval('#zuanzhan > div > div > div:nth-child(3) > div:nth-child(3)', el => el.innerText)
            
        let house_info1 = {}
        let house_info2 = {}
        try{
            house_info1 = await page.$eval('.base > .content > ul', el => {
                let child_obj = {}
                for(let idx = 0; idx < el.childElementCount; idx++){
                    let name_len = el.children[idx].children[0].innerText.length
                    let obj = el.children[idx].innerText
                    child_obj[obj.substr(0,name_len)] = obj.substr(name_len).trim()
                }
                return child_obj
            })
            house_info2 = await page.$eval('.transaction > .content > ul', el => {
                let child_obj = {}
                for(let idx = 0; idx < el.childElementCount; idx++){
                    let name_len = el.children[idx].children[0].innerText.length
                    let obj = el.children[idx].innerText
                    child_obj[obj.substr(0,name_len)] = obj.substr(name_len).trim()
                }
                return child_obj
            })
        }catch(err){
            console.log(err)
        }

        let xml_name = {"房屋户型":"null", "所在楼层":"null", "建筑面积":"null","户型结构":"null", "套内面积":"null", "建筑类型":"null", "房屋朝向":"null", 
        "建筑结构":"null", "装修情况":"null","梯户比例":"null", "配备电梯":"null", "挂牌时间":"null", "交易权属":"null", "上次交易":"null", 
        "房屋用途":"null", "房屋年限":"null", "产权所属":"null", "抵押信息":"null", "房本备件":"null"}
        for (let property in house_info1) {
            if(xml_name.hasOwnProperty(property)) xml_name[property] = house_info1[property]
        }
        for (let property in house_info2) {
            if(xml_name.hasOwnProperty(property)) xml_name[property] = house_info2[property]
        }
        let date_str = new Date().toJSON().split('T')[0]
        let house_hash = crypto.createHash('md5').update(house_id+price+unit_price).digest('hex')
        let content = house_id + "\t" + house_hash + "\t" + price + "\t" + unit_price + "\t" + community_name + "\t" + county_name +
                    "\t" + town_name + "\t" + agent_name + "\t" + agent_company + "\t" + agent_call
        for (let property in xml_name) {
            content = content + "\t" + xml_name[property]
        }
        content = content + "\t" + date_str + "\r\n"

        console.log(house_id)
        if(house_id_hash.hasOwnProperty(house_id) && house_id_hash[house_id] == house_hash) continue
        console.log("############" + house_id)
        try {
            house_id_hash[house_id] = house_hash
            fs.appendFileSync('./lianjia.csv', content)
        } catch (err) {
            console.error(err)
        }
    }
    await browser.close()
})()
